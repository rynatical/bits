import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, MotionConfig, useDragControls, useIsPresent } from 'framer-motion';
import { Camera, Image as ImageIcon, Loader2, Trash2, X } from 'lucide-react';
import { ApiUser, AvatarAnswer, bitsApi, BitsApiError } from '../api/client';
import { Friend } from '../types';
import { CENTERED, coverSize, Crop, drawAvatar, MAX_ZOOM, moveCrop, PhotoSize, zoomCrop } from '../utils/avatarCrop';
import { playSoftTap } from '../utils/sound';
import { useTapOutside } from '../utils/useTapOutside';
import { DiscardDialog, useAskBeforeLeaving } from './DiscardDialog';

const SAVE_TIMEOUT_MS = 30_000;

const newSaveId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');

interface EditAvatarSheetProps {
  person: Friend;
  onClose: () => void;
  /** The saved person. Without `avatarUrl` the picture was removed. */
  onSaved: (user: ApiUser) => void;
}

/** The server's own words when it refused the picture, otherwise plain advice. */
function explain(err: unknown, what: 'saved' | 'removed'): string {
  const failed = `Your picture couldn't be ${what}.`;
  if (!(err instanceof BitsApiError)) return `${failed} Try again.`; // this phone could not draw it
  if (err.status === 0) return `${failed} Check your connection and try again.`;
  if (err.status === 401) return "You're signed out. Sign in again to change your picture.";
  if (err.fromBits && [400, 413, 429, 503, 507].includes(err.status)) return err.message;
  return `${failed} Try again in a minute.`;
}

export const EditAvatarSheet: React.FC<EditAvatarSheetProps> = ({ person, onClose, onSaved }) => {
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef<AbortController | null>(null); // `busy` shows a moment later, too late for a quick second tap
  const [error, setError] = useState<string | null>(null);
  const [askRemove, setAskRemove] = useState(false);
  const cameraRef = useRef<HTMLInputElement>(null);
  const libraryRef = useRef<HTMLInputElement>(null);
  const dragControls = useDragControls();
  const here = useRef({ open: true, photoUrl }); // what is on screen when an answer comes late

  useEffect(() => {
    here.current = { open: true, photoUrl };
    return () => {
      here.current.open = false;
      if (photoUrl) URL.revokeObjectURL(photoUrl);
    };
  }, [photoUrl]);

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // so the same photo can be chosen again
    if (!file) return;
    setError(null);
    setPhotoUrl(URL.createObjectURL(file));
  };

  const run = async (
    what: 'saved' | 'removed',
    request: (saveId: string, signal: AbortSignal) => Promise<AvatarAnswer>
  ) => {
    if (running.current) return;
    const abort = new AbortController();
    running.current = abort;
    playSoftTap();
    setError(null);
    setBusy(true);
    const saveId = newSaveId();
    /** Finishes if this very change is what the server has now, and not one made on another phone. */
    const finish = (now: AvatarAnswer): boolean => {
      if (what === 'saved' ? now.saveId !== saveId : now.user.avatarUrl) return false;
      const { open, photoUrl: placing } = here.current;
      if (open && (!placing || placing === photoUrl)) onSaved(now.user); // closes the sheet, so not over a newer photo
      return true;
    };
    const timer = window.setTimeout(() => abort.abort(), SAVE_TIMEOUT_MS);
    try {
      if (!finish(await request(saveId, abort.signal))) throw new Error('Another phone changed it since');
    } catch (err: unknown) {
      if (running.current === abort) {
        running.current = null;
        setBusy(false);
        setError(explain(err, what));
      }
      if (!(err instanceof BitsApiError) || err.status !== 0) return;
      // Stopped, or no answer: the server may have done it all the same
      const now = await bitsApi.getAvatar().catch(() => null);
      if (now && !running.current) finish(now);
    } finally {
      window.clearTimeout(timer);
    }
  };

  const stop = () => {
    running.current?.abort();
    running.current = null;
    setBusy(false);
  };

  const { leave, question, stay } = useAskBeforeLeaving(photoUrl !== null, "It isn't saved yet, and it won't be kept.");
  const stopAndLeave = (go: () => void) => {
    stop();
    leave(go);
  };
  const backToChoices = () => {
    setPhotoUrl(null);
    setError(null);
  };
  const tapOutside = useTapOutside(() => {
    // While a photo is being placed, a drag that ends out here must not throw it away.
    if (!photoUrl) stopAndLeave(onClose);
  });

  const present = useIsPresent(); // false while it slides out
  const layerRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const onEscape = useRef(() => {});
  onEscape.current = () => {
    if (askRemove) setAskRemove(false);
    else if (stay) stay();
    else stopAndLeave(onClose);
  };
  // Before the effect below, because focus goes back in this order
  const asking = askRemove || stay !== null;
  useEffect(() => {
    if (!asking) return;
    const askedFrom = document.activeElement as HTMLElement | null;
    layerRef.current?.querySelector<HTMLElement>('[role="alertdialog"] button:last-child')?.focus(); // the "no"
    return () => askedFrom?.focus({ preventScroll: true });
  }, [asking]);
  useEffect(() => {
    if (!present) return;
    const openedFrom = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onEscape.current();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      openedFrom?.focus({ preventScroll: true });
    };
  }, [present]);

  const placing = photoUrl !== null; // then the photo takes the focus
  useEffect(() => {
    if (present && !placing) sheetRef.current?.focus({ preventScroll: true });
  }, [present, placing]);

  const choices = [
    { label: 'Take a photo', icon: Camera, onClick: () => cameraRef.current?.click() },
    { label: 'Choose from your photos', icon: ImageIcon, onClick: () => libraryRef.current?.click() },
  ];

  return (
    <MotionConfig reducedMotion="user">
      <motion.div
        ref={layerRef}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={tapOutside}
        className="absolute inset-0 z-[62] flex items-end justify-center bg-black/55 backdrop-blur-xs"
      >
        <motion.div
          ref={sheetRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label="Profile picture"
          initial={{ y: '100%' }}
          animate={{ y: 0 }}
          exit={{ y: '100%' }}
          transition={{ type: 'spring', stiffness: 360, damping: 34 }}
          drag="y"
          dragControls={dragControls}
          dragListener={false}
          dragConstraints={{ top: 0, bottom: 0 }}
          dragElastic={{ top: 0, bottom: 0.45 }}
          onDragEnd={(_, info) => {
            if (info.offset.y > 110 || info.velocity.y > 500) stopAndLeave(onClose);
          }}
          onClick={(e) => e.stopPropagation()}
          className="w-full max-h-full overflow-y-auto no-scrollbar rounded-t-[32px] bg-[var(--bg-grouped)] border-t border-[var(--glass-border)] shadow-2xl px-4 safe-bottom outline-none"
        >
          {/* Only this part pulls the sheet down; below it a finger moves the photo */}
          <div
            onPointerDown={(e) => dragControls.start(e)}
            className="-mx-4 px-4 pt-2.5 pb-3.5 touch-none select-none"
          >
            <div className="w-10 h-1 mx-auto rounded-full bg-[var(--label-tertiary)]/45" />
            <div className="pt-3 min-h-11 flex items-center justify-between">
              <h3 className={`font-display text-[17px] font-bold text-[var(--label-primary)] ${photoUrl ? 'mx-auto' : 'pl-1'}`}>
                {photoUrl ? 'Move and zoom' : 'Profile picture'}
              </h3>
              {!photoUrl && (
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.9 }}
                  onClick={() => stopAndLeave(onClose)}
                  aria-label="Close"
                  className="tap-area w-8 h-8 rounded-full bg-[var(--bg-secondary)] text-[var(--label-secondary)] flex items-center justify-center cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </motion.button>
              )}
            </div>
          </div>

          {photoUrl ? (
            <PlacePhoto
              photoUrl={photoUrl}
              saving={busy}
              error={error}
              onCancel={() => stopAndLeave(backToChoices)}
              onUnreadable={() => {
                setPhotoUrl(null);
                setError("That photo couldn't be opened. Try another one.");
              }}
              onSave={(photo, crop) =>
                void run('saved', async (saveId, signal) =>
                  bitsApi.setAvatar(await drawAvatar(photo, crop), saveId, signal)
                )
              }
            />
          ) : (
            <div className="pb-3 space-y-3.5">
              {error && <ErrorNote>{error}</ErrorNote>}

              <div className="ios-card rounded-[22px] overflow-hidden divide-y divide-[var(--separator)]">
                {choices.map(({ label, icon: Icon, onClick }) => (
                  <button
                    key={label}
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      playSoftTap();
                      onClick();
                    }}
                    className="w-full h-14 px-4 flex items-center gap-3 text-left text-[15px] font-semibold text-[var(--label-primary)] active:bg-[var(--bg-secondary)] cursor-pointer"
                  >
                    <Icon className="w-5 h-5 text-[var(--warm-accent)]" />
                    {label}
                  </button>
                ))}
                {person.avatarUrl && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      playSoftTap();
                      setAskRemove(true);
                    }}
                    className="w-full h-14 px-4 flex items-center gap-3 text-left text-[15px] font-semibold text-[var(--danger)] active:bg-[var(--bg-secondary)] cursor-pointer"
                  >
                    {busy ? <Loader2 className="w-5 h-5 animate-spin" /> : <Trash2 className="w-5 h-5" />}
                    {busy ? 'Removing…' : 'Remove picture'}
                  </button>
                )}
              </div>
            </div>
          )}

          <input ref={cameraRef} type="file" accept="image/*" capture="user" onChange={handleFile} className="hidden" />
          <input ref={libraryRef} type="file" accept="image/*" onChange={handleFile} className="hidden" />
        </motion.div>

        {question}
        <AnimatePresence>
          {askRemove && (
            <DiscardDialog
              title="Remove your picture?"
              text="Your friends will see your initials instead."
              confirmLabel="Remove"
              cancelLabel="Keep it"
              onCancel={() => setAskRemove(false)}
              onConfirm={() => {
                setAskRemove(false);
                void run('removed', (_saveId, signal) => bitsApi.removeAvatar(signal));
              }}
            />
          )}
        </AnimatePresence>
      </motion.div>
    </MotionConfig>
  );
};

const ErrorNote: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p
    role="alert"
    className="text-[13px] leading-snug font-medium text-[var(--label-primary)] bg-[var(--danger)]/10 rounded-[14px] px-3.5 py-2.5"
  >
    {children}
  </p>
);

/** One press moves the photo this far, in circle widths. */
const ARROW_STEP = 0.05;
const ARROWS: Record<string, [x: number, y: number] | undefined> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

interface PlacePhotoProps {
  photoUrl: string;
  saving: boolean;
  error: string | null;
  onCancel: () => void;
  onUnreadable: () => void;
  onSave: (photo: HTMLImageElement, crop: Crop) => void;
}

/** Drag or arrow keys to move, two fingers or the slider to zoom. What is inside the circle becomes the picture. */
const PlacePhoto: React.FC<PlacePhotoProps> = ({ photoUrl, saving, error, onCancel, onUnreadable, onSave }) => {
  const [size, setSize] = useState<PhotoSize | null>(null); // known once the photo has loaded
  const [crop, setCrop] = useState<Crop>(CENTERED);
  const photoRef = useRef<HTMLImageElement>(null);
  const stageRef = useRef<HTMLDivElement>(null); // the circle touches its edges
  const fingers = useRef(new Map<number, { x: number; y: number }>());

  useEffect(() => stageRef.current?.focus({ preventScroll: true }), []);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    const arrow = ARROWS[e.key];
    if (!arrow || !size || saving) return;
    e.preventDefault(); // or the sheet scrolls
    setCrop((c) => moveCrop(size, c, arrow[0] * ARROW_STEP, arrow[1] * ARROW_STEP));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (saving) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const from = fingers.current.get(e.pointerId);
    const circle = stageRef.current?.getBoundingClientRect();
    if (!from || !circle || !size) return;
    const to = { x: e.clientX, y: e.clientY };
    const still = [...fingers.current].find(([id]) => id !== e.pointerId)?.[1];
    fingers.current.set(e.pointerId, to);
    if (saving) return; // also for a finger that was on the photo before

    if (!still) {
      setCrop((c) => moveCrop(size, c, (to.x - from.x) / circle.width, (to.y - from.y) / circle.height));
      return;
    }
    // Fingers report one at a time: zoom around the one that did not move just now.
    const spread = (p: { x: number; y: number }) => Math.max(1, Math.hypot(p.x - still.x, p.y - still.y));
    const ratio = spread(to) / spread(from);
    const around = {
      x: (still.x - circle.left) / circle.width - 0.5,
      y: (still.y - circle.top) / circle.height - 0.5,
    };
    setCrop((c) => zoomCrop(size, c, c.zoom * ratio, around));
  };

  const handlePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    fingers.current.delete(e.pointerId);
  };

  const cover = size ? coverSize(size) : { width: 1, height: 1 };

  return (
    // With the phone sideways the controls go beside the photo, so that Save stays in view
    <div className="pb-3 flex flex-col gap-4 [@media(max-height:500px)]:flex-row [@media(max-height:500px)]:items-center">
      <div
        ref={stageRef}
        tabIndex={0}
        role="group"
        aria-label="Move the photo with a finger or the arrow keys"
        onKeyDown={handleKeyDown}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        className="relative shrink-0 w-full max-w-[calc(100dvh-15rem)] mx-auto [@media(max-height:500px)]:max-w-[min(50%,calc(100dvh-6rem))] aspect-square rounded-[24px] overflow-hidden bg-black flex items-center justify-center touch-none select-none cursor-grab active:cursor-grabbing"
      >
        <img
          ref={photoRef}
          src={photoUrl}
          alt="The photo you chose"
          draggable={false}
          onLoad={(e) => {
            const { naturalWidth: width, naturalHeight: height } = e.currentTarget;
            if (width && height) setSize({ width, height });
            else onUnreadable();
          }}
          onError={onUnreadable}
          className={`absolute max-w-none bg-white pointer-events-none protected-media ${size ? '' : 'opacity-0'}`}
          style={{
            width: `${cover.width * 100}%`,
            height: `${cover.height * 100}%`,
            left: `${((1 - cover.width) / 2) * 100}%`,
            top: `${((1 - cover.height) / 2) * 100}%`,
            transform: `translate(${(crop.x / cover.width) * 100}%, ${(crop.y / cover.height) * 100}%) scale(${crop.zoom})`,
          }}
        />
        <div className="absolute inset-0 rounded-full ring-2 ring-inset ring-white/90 shadow-[0_0_0_100vmax_rgba(0,0,0,0.6)] pointer-events-none" />
        {!size && <Loader2 className="absolute w-6 h-6 animate-spin text-white/80" />}
      </div>

      <div className="flex-1 min-w-0 space-y-4">
        <div className="flex items-center gap-3 px-2 text-[var(--label-secondary)]">
          <ImageIcon className="w-4 h-4 shrink-0" />
          <input
            type="range"
            min={1}
            max={MAX_ZOOM}
            step={0.01}
            value={crop.zoom}
            disabled={!size || saving}
            aria-label="Zoom"
            onChange={(e) => {
              const zoom = Number(e.target.value);
              if (size) setCrop((c) => zoomCrop(size, c, zoom));
            }}
            className="flex-1 min-w-0 h-11 accent-[var(--warm-accent)] cursor-pointer"
          />
          <ImageIcon className="w-6 h-6 shrink-0" />
        </div>

        {error && <ErrorNote>{error}</ErrorNote>}

        <div className="grid grid-cols-2 gap-2.5">
          <motion.button
            type="button"
            whileTap={{ scale: 0.96 }}
            onClick={() => {
              playSoftTap();
              onCancel();
            }}
            className="h-12 rounded-full bg-[var(--bg-secondary)] text-[15px] font-semibold text-[var(--label-primary)] cursor-pointer"
          >
            Cancel
          </motion.button>
          <motion.button
            type="button"
            whileTap={{ scale: 0.96 }}
            disabled={!size || saving}
            onClick={() => {
              if (photoRef.current) onSave(photoRef.current, crop);
            }}
            className="h-12 rounded-full bg-[var(--warm-accent)] text-[15px] font-bold text-[var(--warm-accent-fg)] flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
          >
            {saving && <Loader2 className="w-4 h-4 animate-spin [@media(max-height:500px)]:hidden" />}
            {saving ? 'Saving…' : 'Save'}
          </motion.button>
        </div>
      </div>
    </div>
  );
};

import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { Camera, Image as ImageIcon, Loader2, Trash2, X } from 'lucide-react';
import { ApiUser, bitsApi, BitsApiError } from '../api/client';
import { Friend } from '../types';
import { CENTERED, coverSize, Crop, drawAvatar, MAX_ZOOM, moveCrop, PhotoSize, zoomCrop } from '../utils/avatarCrop';
import { playSoftTap } from '../utils/sound';

const SAVE_TIMEOUT_MS = 30_000;

interface EditAvatarSheetProps {
  person: Friend;
  onClose: () => void;
  /** The saved person. Without `avatarUrl` the picture was removed. */
  onSaved: (user: ApiUser) => void;
}

/** The server's own words when it refused the picture, otherwise plain advice. */
function explain(err: unknown, what: 'saved' | 'removed'): string {
  if (err instanceof BitsApiError && !err.code && [400, 413, 429, 503, 507].includes(err.status)) {
    return err.message;
  }
  const advice = err instanceof BitsApiError ? 'Try again.' : 'Check your connection and try again.';
  return `Your picture couldn't be ${what}. ${advice}`;
}

export const EditAvatarSheet: React.FC<EditAvatarSheetProps> = ({ person, onClose, onSaved }) => {
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false); // `busy` shows a moment later, too late for a quick second tap
  const [error, setError] = useState<string | null>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const libraryRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (photoUrl) return () => URL.revokeObjectURL(photoUrl);
  }, [photoUrl]);

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // so the same photo can be chosen again
    if (!file) return;
    setError(null);
    setPhotoUrl(URL.createObjectURL(file));
  };

  const run = async (what: 'saved' | 'removed', request: (signal: AbortSignal) => Promise<{ user: ApiUser }>) => {
    if (running.current) return;
    running.current = true;
    playSoftTap();
    setError(null);
    setBusy(true);
    const abort = new AbortController();
    const timer = window.setTimeout(() => abort.abort(), SAVE_TIMEOUT_MS);
    try {
      onSaved((await request(abort.signal)).user);
    } catch (err: unknown) {
      setError(explain(err, what));
      setBusy(false);
      running.current = false;
    } finally {
      window.clearTimeout(timer);
    }
  };

  const choices = [
    { label: 'Take a photo', icon: Camera, onClick: () => cameraRef.current?.click() },
    { label: 'Choose from your photos', icon: ImageIcon, onClick: () => libraryRef.current?.click() },
  ];

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onClick={() => {
        // While a photo is being placed, a drag that ends out here must not throw it away.
        if (!photoUrl && !busy) onClose();
      }}
      className="absolute inset-0 z-[62] flex items-end justify-center bg-black/55 backdrop-blur-xs"
    >
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="Profile picture"
        initial={{ y: '100%' }}
        animate={{ y: 0 }}
        exit={{ y: '100%' }}
        transition={{ type: 'spring', stiffness: 360, damping: 34 }}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-h-full overflow-y-auto no-scrollbar rounded-t-[32px] bg-[var(--bg-grouped)] border-t border-[var(--glass-border)] shadow-2xl px-4 pt-2.5 safe-bottom"
      >
        <div className="w-10 h-1 mx-auto rounded-full bg-[var(--label-tertiary)]/45" />

        {photoUrl ? (
          <PlacePhoto
            photoUrl={photoUrl}
            saving={busy}
            error={error}
            onCancel={onClose}
            onUnreadable={() => {
              setPhotoUrl(null);
              setError("That photo couldn't be opened. Try another one.");
            }}
            onSave={(photo, crop) =>
              void run('saved', async (signal) => bitsApi.setAvatar(await drawAvatar(photo, crop), signal))
            }
          />
        ) : (
          <div className="pt-3 pb-3 space-y-3.5">
            <div className="flex items-center justify-between pl-1">
              <h3 className="font-display text-[17px] font-bold text-[var(--label-primary)]">Profile picture</h3>
              <motion.button
                type="button"
                whileTap={{ scale: 0.9 }}
                disabled={busy}
                onClick={onClose}
                aria-label="Close"
                className="relative before:absolute before:-inset-1.5 w-8 h-8 rounded-full bg-[var(--bg-secondary)] text-[var(--label-secondary)] flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </motion.button>
            </div>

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
                  onClick={() => void run('removed', (signal) => bitsApi.removeAvatar(signal))}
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
    </motion.div>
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

interface PlacePhotoProps {
  photoUrl: string;
  saving: boolean;
  error: string | null;
  onCancel: () => void;
  onUnreadable: () => void;
  onSave: (photo: HTMLImageElement, crop: Crop) => void;
}

/** Drag to move, two fingers or the slider to zoom. What is inside the circle becomes the picture. */
const PlacePhoto: React.FC<PlacePhotoProps> = ({ photoUrl, saving, error, onCancel, onUnreadable, onSave }) => {
  const [size, setSize] = useState<PhotoSize | null>(null); // known once the photo has loaded
  const [crop, setCrop] = useState<Crop>(CENTERED);
  const photoRef = useRef<HTMLImageElement>(null);
  const stageRef = useRef<HTMLDivElement>(null); // the circle touches its edges
  const fingers = useRef(new Map<number, { x: number; y: number }>());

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
    <div className="pt-3 pb-3 space-y-4">
      <h3 className="font-display text-[17px] font-bold text-center text-[var(--label-primary)]">Move and zoom</h3>

      <div
        ref={stageRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        className="relative w-full aspect-square rounded-[24px] overflow-hidden bg-black flex items-center justify-center touch-none select-none cursor-grab active:cursor-grabbing"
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
          className="flex-1 h-11 accent-[var(--warm-accent)] cursor-pointer"
        />
        <ImageIcon className="w-6 h-6 shrink-0" />
      </div>

      {error && <ErrorNote>{error}</ErrorNote>}

      <div className="grid grid-cols-2 gap-2.5">
        <motion.button
          type="button"
          whileTap={{ scale: 0.96 }}
          disabled={saving}
          onClick={() => {
            playSoftTap();
            onCancel();
          }}
          className="h-12 rounded-full bg-[var(--bg-secondary)] text-[15px] font-semibold text-[var(--label-primary)] disabled:opacity-50 cursor-pointer"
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
          {saving && <Loader2 className="w-4 h-4 animate-spin" />}
          {saving ? 'Saving…' : 'Save'}
        </motion.button>
      </div>
    </div>
  );
};

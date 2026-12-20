import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { Loader2, Search, Sparkles, Trash2, X } from 'lucide-react';
import { CommentGif } from '../types';
import { useBackLayer } from '../utils/backStack';
import { GifBusyError, gifProvider, searchOfficialGifs } from '../utils/gifClient';
import { playSoftTap } from '../utils/sound';

interface AutoplayGifProps {
  gif: CommentGif;
  className?: string;
}

/**
 * Inline, visible-while-scrolling, strictly autoplaying, NON-pausable official GIF renderer.
 * Uses GPU-accelerated MP4 (<video autoplay loop muted playsinline>) with IntersectionObserver
 * to pause off-screen decoders so 120Hz scrolling stays silky even in long comment threads.
 */
export const AutoplayGif: React.FC<AutoplayGifProps> = ({ gif, className = '' }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  // The address that did not load, so another GIF in the same place starts afresh
  const [failed, setFailed] = useState<string[]>([]);
  const source = [gif.mp4Url, gif.webpUrl].find((url) => url && !failed.includes(url));
  const giveUpOn = (url: string) => setFailed((urls) => [...urls, url]);

  useEffect(() => {
    const vid = videoRef.current;
    const node = containerRef.current;
    if (!vid || !node) return;

    if (typeof IntersectionObserver === 'undefined') {
      vid.play().catch(() => {});
      return () => {
        vid.pause();
        vid.removeAttribute('src');
        vid.load();
      };
    }

    const obs = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            vid.play().catch(() => {});
          } else {
            vid.pause();
          }
        }
      },
      { rootMargin: '80px 0px' }
    );
    obs.observe(node);
    return () => {
      obs.disconnect();
      // Release iOS/Android hardware video decoder cleanly on unmount (fixes F5!)
      vid.pause();
      vid.removeAttribute('src');
      vid.load();
    };
  }, [gif.mp4Url]);

  const aspectRatio = gif.width && gif.height ? `${gif.width} / ${gif.height}` : '4 / 3';

  return (
    <div
      ref={containerRef}
      style={{ aspectRatio }}
      className={`relative overflow-hidden rounded-[16px] bg-[var(--bg-secondary)] border border-[var(--separator)] select-none ${className}`}
    >
      {!source ? (
        <p className="absolute inset-0 flex items-center justify-center p-2 text-center text-[12.5px] leading-snug text-[var(--label-secondary)]">
          This GIF doesn&apos;t load
        </p>
      ) : source === gif.mp4Url ? (
        <video
          ref={videoRef}
          src={gif.mp4Url}
          poster={gif.webpUrl || undefined}
          preload="metadata"
          loop
          muted
          playsInline
          disablePictureInPicture
          controls={false}
          aria-label={gif.title}
          onError={() => giveUpOn(source)}
          className="w-full h-full object-cover pointer-events-none"
        />
      ) : (
        <img
          src={source}
          alt={gif.title}
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => giveUpOn(source)}
          className="w-full h-full object-cover pointer-events-none"
        />
      )}
    </div>
  );
};

interface GifKeyboardDrawerProps {
  onSelectGif: (gif: CommentGif) => void;
  onClose: () => void;
  /** User's saved custom GIFs clipped from circle videos. */
  savedGifs?: CommentGif[];
  onDeleteSavedGif?: (gifId: string) => void;
  /** Optional shortcut to clip a GIF from the current video post. */
  onMakeGifFromPost?: () => void;
}

/** The providers allow few calls an hour for the whole app, so wait until typing stops. */
const TYPING_PAUSE_MS = 400;
const MIN_QUERY_LENGTH = 2;

const QUICK_TAGS = ['Laugh', 'Yes', 'Celebration', 'Mood', 'Coffee', 'Mind Blown'];

/**
 * In-app Instagram/iMessage-style GIF Keyboard Drawer.
 * Connects directly from mobile to the official KLIPY or GIPHY API, so no GIF passes through our server.
 */
export const GifKeyboardDrawer: React.FC<GifKeyboardDrawerProps> = ({
  onSelectGif,
  onClose,
  savedGifs = [],
  onDeleteSavedGif,
  onMakeGifFromPost,
}) => {
  useBackLayer(onClose);
  const provider = gifProvider();
  const providerName = provider?.name ?? null;
  const [tab, setTab] = useState<'provider' | 'mine'>(() => (providerName ? 'provider' : 'mine'));
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<CommentGif[]>([]);
  const [loading, setLoading] = useState(Boolean(providerName));
  const [problem, setProblem] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Answers are kept only while this drawer is open
  const answersRef = useRef(new Map<string, Promise<CommentGif[]>>());

  const typed = query.trim().toLowerCase();
  const search = typed.length >= MIN_QUERY_LENGTH ? typed : '';

  useEffect(() => {
    if (!providerName || tab !== 'provider') return;
    let cancelled = false;
    const answers = answersRef.current;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setProblem(null);
      try {
        let answer = answers.get(search);
        if (!answer) {
          answer = searchOfficialGifs(search);
          answers.set(search, answer);
        }
        const found = await answer;
        if (!cancelled) setItems(found);
      } catch (err: unknown) {
        answers.delete(search);
        if (!cancelled) {
          setProblem(
            err instanceof GifBusyError
              ? 'GIFs are busy right now. Try again later.'
              : "Couldn't load GIFs."
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, search && !answers.has(search) ? TYPING_PAUSE_MS : 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [providerName, tab, search, attempt]);

  const showMine = !provider || tab === 'mine';

  return (
    <motion.div
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: 292, opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      transition={{ type: 'spring', stiffness: 400, damping: 34 }}
      className="border-t border-[var(--separator)] bg-[var(--bg-card)] flex flex-col overflow-hidden"
    >
      {/* Top Bar: Switcher (when provider exists) or My GIFs header + Close */}
      {provider ? (
        <div className="px-3 pt-2 pb-1.5 flex items-center justify-between gap-2 shrink-0">
          <div className="inline-flex p-0.5 rounded-full bg-[var(--bg-secondary)]">
            <button
              type="button"
              onClick={() => {
                playSoftTap();
                setTab('provider');
              }}
              className={`px-3 py-1 rounded-full text-[11.5px] font-semibold cursor-pointer transition-colors ${
                !showMine
                  ? 'bg-[var(--bg-card)] text-[var(--label-primary)] shadow-2xs'
                  : 'text-[var(--label-secondary)]'
              }`}
            >
              {provider.name}
            </button>
            <button
              type="button"
              onClick={() => {
                playSoftTap();
                setTab('mine');
              }}
              className={`px-3 py-1 rounded-full text-[11.5px] font-semibold cursor-pointer transition-colors inline-flex items-center gap-1 ${
                showMine
                  ? 'bg-[var(--bg-card)] text-[var(--label-primary)] shadow-2xs'
                  : 'text-[var(--label-secondary)]'
              }`}
            >
              <Sparkles className="w-3 h-3 text-[var(--warm-accent)]" />
              <span>My GIFs{savedGifs.length > 0 ? ` (${savedGifs.length})` : ''}</span>
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close GIF keyboard"
            className="tap-area w-8 h-8 rounded-full bg-[var(--bg-secondary)] text-[var(--label-secondary)] flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      ) : (
        <div className="px-3 pt-2.5 pb-2 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <Sparkles className="w-3.5 h-3.5 text-[var(--warm-accent)] shrink-0" />
            <span className="text-[13px] font-bold text-[var(--label-primary)] truncate">
              My GIFs{savedGifs.length > 0 ? ` (${savedGifs.length})` : ''}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {onMakeGifFromPost && (
              <button
                type="button"
                onClick={() => {
                  playSoftTap();
                  onMakeGifFromPost();
                }}
                className="tap-area h-8 px-2.5 rounded-full bg-[var(--warm-tint)] text-[var(--warm-accent)] text-[11.5px] font-bold inline-flex items-center gap-1 cursor-pointer"
              >
                <Sparkles className="w-3 h-3" />
                <span>Make from video</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close GIF keyboard"
              className="tap-area w-8 h-8 rounded-full bg-[var(--bg-secondary)] text-[var(--label-secondary)] flex items-center justify-center cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {showMine ? (
        <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-3 pb-3">
          {provider && onMakeGifFromPost && (
            <div className="pb-2 flex justify-end">
              <button
                type="button"
                onClick={() => {
                  playSoftTap();
                  onMakeGifFromPost();
                }}
                className="h-8 px-3 rounded-full bg-[var(--warm-tint)] text-[var(--warm-accent)] text-[11.5px] font-bold inline-flex items-center gap-1 cursor-pointer"
              >
                <Sparkles className="w-3 h-3" />
                <span>Make GIF from this video</span>
              </button>
            </div>
          )}

          {savedGifs.length === 0 ? (
            <div className="h-full min-h-[150px] flex flex-col items-center justify-center text-center gap-2 px-4 text-[var(--label-secondary)] text-[13px]">
              <p className="font-semibold text-[var(--label-primary)]">No saved GIFs yet</p>
              <p className="text-[12px] leading-snug max-w-[230px]">
                Tap GIF on any video in your feed to clip a short loop and use it in comments or replies.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {savedGifs.map((gif) => (
                <div key={gif.id} className="relative group">
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.95 }}
                    onClick={() => {
                      playSoftTap();
                      onSelectGif(gif);
                    }}
                    className="relative block w-full rounded-[14px] overflow-hidden cursor-pointer text-left"
                  >
                    <AutoplayGif gif={gif} className="w-full h-[94px] rounded-[14px]" />
                    <span className="pointer-events-none absolute inset-x-0 bottom-0 px-2 py-1 bg-gradient-to-t from-black/75 to-transparent text-[10.5px] font-semibold text-white truncate">
                      {gif.title}
                    </span>
                  </motion.button>
                  {onDeleteSavedGif && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        playSoftTap();
                        onDeleteSavedGif(gif.id);
                      }}
                      aria-label={`Remove ${gif.title}`}
                      className="tap-area absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-black/65 backdrop-blur-sm text-white/90 flex items-center justify-center cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
          {/* Search Bar */}
          <div className="px-3 pb-2 flex items-center gap-2 shrink-0">
            <div className="flex-1 h-9 rounded-full bg-[var(--bg-secondary)] px-3 flex items-center gap-2">
              <Search className="w-3.5 h-3.5 text-[var(--label-tertiary)] shrink-0" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={`Search ${provider?.name ?? 'GIFs'}`}
                className="flex-1 bg-transparent text-[16px] leading-none text-[var(--label-primary)] placeholder:text-[var(--label-tertiary)] outline-none"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label="Clear GIF search"
                  className="tap-area text-[var(--label-tertiary)] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Quick Reaction Chips */}
          <div className="px-3 py-2.5 -mt-2 flex items-center gap-1.5 overflow-x-auto no-scrollbar shrink-0">
            {QUICK_TAGS.map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => {
                  playSoftTap();
                  setQuery(tag);
                }}
                className={`tap-area shrink-0 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer transition-colors ${
                  query.toLowerCase() === tag.toLowerCase()
                    ? 'bg-[var(--warm-accent)] text-[var(--warm-accent-fg)]'
                    : 'bg-[var(--bg-secondary)] text-[var(--label-secondary)]'
                }`}
              >
                {tag}
              </button>
            ))}
          </div>

          {/* Autoplaying GIF Grid */}
          <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-3 pb-2">
            {loading ? (
              <div className="h-full flex items-center justify-center text-[var(--label-tertiary)] gap-2 text-[12px]">
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Loading GIFs…</span>
              </div>
            ) : problem || items.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center gap-2.5 text-[var(--label-secondary)] text-[13px]">
                {problem ?? 'No GIFs found.'}
                {problem && (
                  <button
                    type="button"
                    onClick={() => {
                      playSoftTap();
                      setAttempt((n) => n + 1);
                    }}
                    className="tap-area h-9 px-5 rounded-full bg-[var(--bg-secondary)] text-[13px] font-semibold text-[var(--label-primary)] cursor-pointer"
                  >
                    Try again
                  </button>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                {items.map((gif) => (
                  <motion.button
                    key={`${gif.provider}-${gif.id}`}
                    type="button"
                    whileTap={{ scale: 0.95 }}
                    onClick={() => {
                      playSoftTap();
                      onSelectGif(gif);
                    }}
                    className="relative rounded-[14px] overflow-hidden cursor-pointer text-left group"
                  >
                    <AutoplayGif gif={gif} className="w-full h-[94px] rounded-[14px]" />
                    <span className="pointer-events-none absolute inset-x-0 bottom-0 px-2 py-1 bg-gradient-to-t from-black/75 to-transparent text-[10.5px] font-semibold text-white truncate">
                      {gif.title}
                    </span>
                  </motion.button>
                ))}
              </div>
            )}
          </div>

          {/* Both providers require a clearly readable mark */}
          <p className="px-3 py-1.5 border-t border-[var(--separator)] text-center text-[13px] font-bold text-[var(--label-primary)] shrink-0">
            {provider?.attribution}
          </p>
        </>
      )}
    </motion.div>
  );
};

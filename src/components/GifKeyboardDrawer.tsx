import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { Loader2, Search, X } from 'lucide-react';
import { CommentGif } from '../types';
import { searchOfficialGifs } from '../utils/gifClient';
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
      {gif.mp4Url ? (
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
          className="w-full h-full object-cover pointer-events-none"
        />
      ) : (
        <img
          src={gif.webpUrl}
          alt={gif.title}
          loading="lazy"
          decoding="async"
          draggable={false}
          className="w-full h-full object-cover pointer-events-none"
        />
      )}
    </div>
  );
};

interface GifKeyboardDrawerProps {
  onSelectGif: (gif: CommentGif) => void;
  onClose: () => void;
}

const QUICK_TAGS = ['Laugh', 'Yes', 'Celebration', 'Mood', 'Coffee', 'Mind Blown'];

/**
 * In-app Instagram/iMessage-style GIF Keyboard Drawer.
 * Connects directly from mobile to official GIPHY (or KLIPY) API so zero GIF media hits the PC server.
 */
export const GifKeyboardDrawer: React.FC<GifKeyboardDrawerProps> = ({ onSelectGif, onClose }) => {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<CommentGif[]>([]);
  const [attribution, setAttribution] = useState('');
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setFailed(false);
      try {
        const res = await searchOfficialGifs(query);
        if (cancelled) return;
        setItems(res.items);
        setAttribution(res.attribution);
      } catch {
        if (!cancelled) setFailed(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, query ? 220 : 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  return (
    <motion.div
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: 276, opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      transition={{ type: 'spring', stiffness: 400, damping: 34 }}
      className="border-t border-[var(--separator)] bg-[var(--bg-card)] flex flex-col overflow-hidden"
    >
      {/* Search Bar */}
      <div className="px-3 pt-2.5 pb-2 flex items-center gap-2 shrink-0">
        <div className="flex-1 h-9 rounded-full bg-[var(--bg-secondary)] px-3 flex items-center gap-2">
          <Search className="w-3.5 h-3.5 text-[var(--label-tertiary)] shrink-0" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search GIPHY GIFs..."
            className="flex-1 bg-transparent text-[16px] leading-none text-[var(--label-primary)] placeholder:text-[var(--label-tertiary)] outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Clear GIF search"
              className="text-[var(--label-tertiary)] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close GIF keyboard"
          className="w-8 h-8 rounded-full bg-[var(--bg-secondary)] text-[var(--label-secondary)] flex items-center justify-center cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Quick Reaction Chips */}
      <div className="px-3 pb-2 flex items-center gap-1.5 overflow-x-auto no-scrollbar shrink-0">
        {QUICK_TAGS.map((tag) => (
          <button
            key={tag}
            type="button"
            onClick={() => {
              playSoftTap();
              setQuery(tag);
            }}
            className={`shrink-0 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer transition-colors ${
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
        ) : failed || items.length === 0 ? (
          <div className="h-full flex items-center justify-center text-[var(--label-tertiary)] text-[12px]">
            {failed ? "Couldn't load GIFs. Try again in a moment." : 'No GIFs found.'}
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

      {/* Mandatory GIPHY / KLIPY Attribution Footer */}
      <div className="px-3 py-1 border-t border-[var(--separator)] flex items-center justify-between text-[10px] text-[var(--label-tertiary)] shrink-0">
        <span>For comments only</span>
        <span className="font-semibold">{attribution}</span>
      </div>
    </motion.div>
  );
};

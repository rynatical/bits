import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { playSoftTap } from '../utils/sound';

interface CaptionProps {
  text: string;
  isActive: boolean;
  /** Told when a long one covers the picture, and when it does no longer. Must not change between renders. */
  onOpen: (open: boolean) => void;
}

/** What somebody wrote under a photo or video. A long one is shortened, so the picture and the name stay free. */
export const Caption: React.FC<CaptionProps> = ({ text, isActive, onOpen }) => {
  const ref = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [isLong, setIsLong] = useState(false);

  useLayoutEffect(() => setOpen(false), [isActive, text]);
  useEffect(() => onOpen(open), [onOpen, open]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    const measure = () => setIsLong(el.scrollHeight > el.clientHeight + 1);
    measure();
    const onResize = new ResizeObserver(measure); // the phone is turned
    onResize.observe(el);
    return () => onResize.disconnect();
  }, [text, open]);

  return (
    <div>
      <p
        ref={ref}
        data-talk-text={open || undefined}
        className={`text-[15.5px] leading-[1.38] text-white [text-shadow:0_1px_4px_rgb(0_0_0/0.6)] ${
          open
            ? 'overflow-y-auto overscroll-contain no-scrollbar max-h-[max(3em,min(42dvh,calc(100dvh-340px)))]'
            : 'line-clamp-3 [@media(max-height:480px)]:line-clamp-1'
        }`}
      >
        {text}
      </p>
      {isLong && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => {
            playSoftTap();
            setOpen(!open);
          }}
          className="tap-area block text-[13.5px] leading-5 font-semibold text-white cursor-pointer [text-shadow:0_1px_4px_rgb(0_0_0/0.6)]"
        >
          {open ? 'less' : 'more'}
        </button>
      )}
    </div>
  );
};

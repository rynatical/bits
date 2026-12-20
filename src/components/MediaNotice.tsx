import React from 'react';
import { MediaKind, MediaTrouble, mediaWords } from '../utils/mediaFile';
import { TryAgainButton } from './TryAgainButton';

interface MediaNoticeProps {
  kind: MediaKind;
  trouble: MediaTrouble;
  onTry: () => Promise<unknown>;
  /** In a small frame, such as a picture in a profile */
  small?: boolean;
}

/** Why there is no photo or video to see, in the middle of where it would be. */
export const MediaNotice: React.FC<MediaNoticeProps> = ({ kind, trouble, onTry, small = false }) => (
  <div
    className={`pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2.5 px-2 text-center ${
      // On a low screen between the name and the caption, and always above the shade behind the caption
      small
        ? 'z-10'
        : 'z-20 [@media(min-height:481px)_and_(max-height:600px)]:pb-32 [@media(max-height:480px)]:flex-row [@media(max-height:480px)]:pb-26'
    }`}
  >
    <p
      role="status"
      className={`text-white font-medium bg-black/65 backdrop-blur-md ${
        small ? 'px-2.5 py-1.5 rounded-[12px] text-[11.5px] leading-[1.3]' : 'px-4 py-2 rounded-full text-[13px]'
      }`}
    >
      {mediaWords(kind, trouble)}
    </p>
    {trouble === 'waiting' && (
      <TryAgainButton
        onTry={onTry}
        className={`pointer-events-auto bg-white text-[#141413] ${
          small ? 'tap-area h-8 px-3 text-[11.5px]' : 'h-11 px-5 text-[13.5px]'
        }`}
      />
    )}
  </div>
);

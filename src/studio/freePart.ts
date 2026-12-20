// Which part of a video everybody sees in the feed. There it fills the phone, so the sides of a tall one fall
// outside a narrow screen, and the name, caption and buttons lie on top of it.
import { pictureFit } from '../utils/pictureShape';
import type { Box, Size } from './picture';

/** The phones it has to work on, in CSS pixels, with the room that the status bar and the home bar take. */
const PHONES = [
  { width: 320, height: 568, top: 20, bottom: 0 },
  { width: 375, height: 667, top: 20, bottom: 0 },
  { width: 360, height: 640, top: 24, bottom: 0 },
  { width: 360, height: 812, top: 40, bottom: 34 },
  { width: 393, height: 852, top: 59, bottom: 34 },
  { width: 424, height: 956, top: 62, bottom: 34 },
];

/** What FeedCard lays over the picture, measured there, in pixels from the edge of the phone or its bars. */
export const FEED = {
  /** Down to the lower edge of the name. */
  head: 112,
  /** Up to the play bar, over the buttons and the dock. */
  foot: 170,
  captionLine: 21.4,
  /** The line that says whose bit a video replies to. */
  replyLine: 32,
  gap: 10,
  /** The dots at the right that count today's bits; the same is left free at the left, so text stays centred. */
  dots: 13,
};
/** Longer captions reach further up. */
const CAPTION_LINES = 2;
const AIR_PX = 8;
const SIDE_PX = FEED.dots + 3;

/** The part of the picture that is in view on all of them, in pixels of the picture. */
export function freePart(frame: Size, isReply: boolean): Box {
  const foot = FEED.foot + FEED.gap + CAPTION_LINES * FEED.captionLine + (isReply ? FEED.replyLine + FEED.gap : 0);
  const fills = pictureFit(frame) === 'full-height';
  const edge = 0.035 * Math.min(frame.width, frame.height);
  let [left, top, right, bottom] = [edge, edge, frame.width - edge, frame.height - edge];
  for (const phone of PHONES) {
    const scale = fills ? phone.height / frame.height : phone.width / frame.width;
    const x = (phone.width - frame.width * scale) / 2;
    const y = (phone.height - frame.height * scale) / 2;
    left = Math.max(left, (SIDE_PX - x) / scale);
    right = Math.min(right, (phone.width - SIDE_PX - x) / scale);
    top = Math.max(top, (phone.top + FEED.head + AIR_PX - y) / scale);
    bottom = Math.min(bottom, (phone.height - phone.bottom - foot - AIR_PX - y) / scale);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

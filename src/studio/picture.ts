// Draws one moment of the edit onto a canvas. The preview and the finished file both come from
// drawFrame, which is what makes them identical.
import { freePart } from './freePart';
import { mainAt, overlayAt, StudioProject, StudioTrack, TEXT_STARTS_AT, textsAt } from './timeline';

const SHORT_SIDE = 720;
const LONG_SIDE = 1280;
const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", system-ui, sans-serif';

export interface Size {
  width: number;
  height: number;
}

export interface Box extends Size {
  x: number;
  y: number;
}

/** Anything a layer can be drawn from, with its own shape. */
export interface LayerPicture extends Size {
  image: CanvasImageSource;
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** The finished video keeps the clip's own shape. Video encoders need even sides. */
export function frameSize(clip: Size): Size {
  const short = Math.min(clip.width, clip.height);
  const long = Math.max(clip.width, clip.height);
  const scale = Math.min(1, SHORT_SIDE / short, LONG_SIDE / long);
  return { width: even(clip.width * scale), height: even(clip.height * scale) };
}

/** Where a second clip or photo sits: top right in the free part, in its own shape, about a thirteenth of the picture. */
export function overlayBox(frame: Size, layer: Size, free: Box): Box {
  const base = Math.min(frame.width, frame.height);
  const area = 0.0765 * base * base;
  const ratio = layer.width / layer.height;
  const width = Math.min(Math.sqrt(area * ratio), free.width * 0.5);
  const height = Math.min(width / ratio, free.height * 0.7);
  return { x: free.x + free.width - height * ratio, y: free.y, width: height * ratio, height };
}

export interface LightStep {
  op: GlobalCompositeOperation;
  /** 0 black to 1 white */
  gray: number;
  alpha: number;
}

/**
 * Brightness and contrast as plain fills over the picture. Safari has no canvas filters, and these
 * blends work out to exactly what the CSS filters brightness(1 + b/100) contrast(1 + c/100) do,
 * which is how bits published before the studio made real files are still shown.
 */
export function lightSteps(brightness: number, contrast: number): LightStep[] {
  const steps: LightStep[] = [];
  const b = 1 + brightness / 100;
  const c = 1 + contrast / 100;
  const scaleUp = (by: number): LightStep => ({ op: 'color-dodge', gray: 1 - 1 / by, alpha: 1 });
  if (b < 1) steps.push({ op: 'source-over', gray: 0, alpha: 1 - b });
  if (b > 1) steps.push(scaleUp(b));
  if (c < 1) steps.push({ op: 'source-over', gray: 0.5, alpha: 1 - c });
  if (c > 1) {
    // Stretch down from white first, then up from black: together (x - 0.5) * c + 0.5.
    steps.push({ op: 'color-burn', gray: (c + 1) / (2 * c), alpha: 1 });
    steps.push(scaleUp((c + 1) / 2));
  }
  return steps;
}

/** Breaks text into lines no wider than maxWidth; a single word that is too long is split. */
export function wrapText(text: string, maxWidth: number, measure: (s: string) => number): string[] {
  const lines: string[] = [];
  let line = '';
  for (let word of text.trim().split(/\s+/)) {
    if (line && measure(`${line} ${word}`) <= maxWidth) {
      line = `${line} ${word}`;
      continue;
    }
    if (line) lines.push(line);
    while (measure(word) > maxWidth) {
      const letters = Array.from(word);
      let fits = letters.length - 1;
      while (fits > 1 && measure(letters.slice(0, fits).join('')) > maxWidth) fits--;
      if (fits < 1) break;
      lines.push(letters.slice(0, fits).join(''));
      word = letters.slice(fits).join('');
    }
    line = word;
  }
  if (line) lines.push(line);
  return lines;
}

function roundedRect(ctx: CanvasRenderingContext2D, { x, y, width, height }: Box, radius: number) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

/** Where text goes: `textY` runs from 0, the top of the free part, to 100, its lower edge. */
export function textBox(frame: Size, free: Box, text: string, textY: number, measure: (s: string, size: number) => number) {
  // Phones show a tall picture as high as the screen, so there its width says little about how large text gets.
  let size = Math.round(0.044 * Math.min(frame.width, free.width * 1.3));
  const layOut = () => {
    const padX = size * 0.75;
    const padY = size * 0.32;
    const lineHeight = size * 1.28;
    const lines = wrapText(text, free.width - 2 * padX, (s) => measure(s, size));
    const width = Math.min(free.width, Math.max(...lines.map((line) => measure(line, size))) + 2 * padX);
    return { lines, size, padY, lineHeight, width, height: lines.length * lineHeight + 2 * padY };
  };
  let layout = layOut();
  while (layout.height > free.height && size > 8) {
    size -= 2;
    layout = layOut();
  }
  const { width, height, ...type } = layout;
  const x = free.x + (free.width - width) / 2;
  const y = free.y + (Math.max(0, free.height - height) * textY) / 100;
  return { ...type, box: { x, y, width, height } };
}

const fontOf = (size: number) => `600 ${size}px ${FONT}`;

type TextLayout = ReturnType<typeof textBox>;
const FREE_PART_CACHE = new Map<string, Box>();
const TEXT_LAYOUT_CACHE = new Map<string, TextLayout>();
const MAX_CACHE = 32;

function cachedFreePart(frame: Size, isReply: boolean): Box {
  const key = `${frame.width}x${frame.height}:${isReply ? 1 : 0}`;
  let box = FREE_PART_CACHE.get(key);
  if (!box) {
    if (FREE_PART_CACHE.size >= MAX_CACHE) FREE_PART_CACHE.clear();
    box = freePart(frame, isReply);
    FREE_PART_CACHE.set(key, box);
  }
  return box;
}

function drawText(ctx: CanvasRenderingContext2D, frame: Size, free: Box, isReply: boolean, track: StudioTrack) {
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const words = track.text ?? '';
  const textY = track.textY ?? TEXT_STARTS_AT;
  const key = `${frame.width}x${frame.height}:${isReply ? 1 : 0}:${textY}:${words}`;
  let layout = TEXT_LAYOUT_CACHE.get(key);
  if (!layout) {
    let activeFont = '';
    const measure = (s: string, size: number) => {
      const f = fontOf(size);
      if (f !== activeFont) {
        activeFont = f;
        ctx.font = f;
      }
      return ctx.measureText(s).width;
    };
    layout = textBox(frame, free, words, textY, measure);
    if (TEXT_LAYOUT_CACHE.size >= MAX_CACHE) TEXT_LAYOUT_CACHE.clear();
    TEXT_LAYOUT_CACHE.set(key, layout);
  }
  const { box, lines, size, padY, lineHeight } = layout;
  ctx.font = fontOf(size);
  roundedRect(ctx, box, size * 0.75);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.58)';
  ctx.fill();
  ctx.fillStyle = '#fff';
  lines.forEach((line, i) => ctx.fillText(line, box.x + box.width / 2, box.y + padY + lineHeight * (i + 0.5)));
}

/** pictureOf returns what a track looks like right now, or undefined while it has nothing to show. */
export function drawFrame(
  ctx: CanvasRenderingContext2D,
  frame: Size,
  project: StudioProject,
  t: number,
  pictureOf: (track: StudioTrack) => LayerPicture | undefined
) {
  const main = mainAt(project, t);
  const picture = pictureOf(main);
  if (picture) {
    const picRatio = picture.width > 0 && picture.height > 0 ? picture.width / picture.height : frame.width / frame.height;
    const frameRatio = frame.width / frame.height;
    if (Math.abs(picRatio - frameRatio) <= 0.02) {
      ctx.drawImage(picture.image, 0, 0, frame.width, frame.height);
    } else {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, frame.width, frame.height);
      const scale = Math.min(frame.width / picture.width, frame.height / picture.height);
      const drawW = picture.width * scale;
      const drawH = picture.height * scale;
      ctx.drawImage(picture.image, (frame.width - drawW) / 2, (frame.height - drawH) / 2, drawW, drawH);
    }
  } else {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, frame.width, frame.height);
  }

  const isReply = Boolean(project.isReply);
  const free = cachedFreePart(frame, isReply);
  const overlay = overlayAt(project, t);
  const layer = overlay && pictureOf(overlay);
  const box = layer && overlayBox(frame, layer, free);
  const base = Math.min(frame.width, frame.height);
  if (layer && box) {
    ctx.save();
    roundedRect(ctx, box, base * 0.038);
    ctx.clip();
    ctx.drawImage(layer.image, box.x, box.y, box.width, box.height);
    ctx.restore();
  }

  // Light changes the pictures, not the frame around the layer or the text.
  for (const step of lightSteps(project.brightness, project.contrast)) {
    const level = Math.round(step.gray * 255);
    ctx.globalCompositeOperation = step.op;
    ctx.globalAlpha = step.alpha;
    ctx.fillStyle = `rgb(${level}, ${level}, ${level})`;
    ctx.fillRect(0, 0, frame.width, frame.height);
  }
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;

  if (box) {
    roundedRect(ctx, box, base * 0.038);
    ctx.lineWidth = base * 0.0055;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.stroke();
  }
  for (const text of textsAt(project, t)) drawText(ctx, frame, free, isReply, text);
}

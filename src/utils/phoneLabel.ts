// Who made a video, by the fields its index has for that. Words elsewhere prove nothing: every video from
// YouTube says "produced by Google Inc." in the name of the program that packed it.
// The app and the server (verifyUploadedBufferAuthenticity) ask the same question here.

export interface Box {
  name: string;
  content: Uint8Array;
}

const MAX_BOXES = 1000;

/** The boxes an MP4 or MOV file, or a part of one, is made of. Stops at anything damaged. */
export function boxesOf(bytes: Uint8Array): Box[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const boxes: Box[] = [];
  for (let at = 0; at + 8 <= bytes.length && boxes.length < MAX_BOXES; ) {
    let size = view.getUint32(at);
    let start = at + 8;
    if (size === 1 && at + 16 <= bytes.length) {
      size = Number(view.getBigUint64(at + 8));
      start = at + 16;
    } else if (size === 0) size = bytes.length - at;
    if (at + size < start) break;
    boxes.push({ name: String.fromCharCode(...bytes.subarray(at + 4, at + 8)), content: bytes.subarray(start, at + size) });
    at += size;
  }
  return boxes;
}

/** The longest piece of readable text. */
function textIn(bytes: Uint8Array): string {
  const runs = String.fromCharCode(...bytes.subarray(0, 500)).match(/[ -~]+/g) ?? [];
  return runs.reduce((longest, run) => (run.length > longest.length ? run : longest), '').trim();
}

type Field = [name: string, value: string];

/** Names and values that stand in two lists, side by side: how iPhones and Android write them. */
function keyedFields(meta: Uint8Array): Field[] {
  const isPlain = String.fromCharCode(...meta.subarray(4, 8)) === 'hdlr';
  const parts = boxesOf(isPlain ? meta : meta.subarray(4));
  const keys = parts.find((b) => b.name === 'keys')?.content;
  const list = parts.find((b) => b.name === 'ilst')?.content;
  if (!keys || !list) return [];
  const names = boxesOf(keys.subarray(8)).map((key) => String.fromCharCode(...key.content.subarray(0, 200)));
  return boxesOf(list).flatMap(({ name, content }): Field[] => {
    const [a, b, c, d] = [...name].map((char) => char.charCodeAt(0));
    const key = names[((a << 24) | (b << 16) | (c << 8) | d) - 1];
    const value = boxesOf(content).find((box) => box.name === 'data')?.content.subarray(8);
    return key && value ? [[key, textIn(value)]] : [];
  });
}

/** Version, length or language come before the text in some. A language can look like a letter of it. */
const textOf = ({ name, content }: Box): Field => [
  name,
  textIn(content.subarray(name === 'auth' ? 6 : name.startsWith('\u00a9') ? 4 : 0)),
];

function fieldsOf(index: Box[]): Field[] {
  return index.flatMap(({ name, content }) => {
    if (name === 'meta') return keyedFields(content);
    if (name !== 'udta') return [];
    return boxesOf(content).flatMap((field): Field[] => {
      if (field.name === 'meta') return keyedFields(field.content); // where ffmpeg puts them
      return field.name === 'smta' ? boxesOf(field.content.subarray(4)).map(textOf) : [textOf(field)];
    });
  });
}

const MAKER_FIELDS = new Set(['com.apple.quicktime.make', 'com.android.manufacturer', '\u00a9mak']);
const MODEL_FIELDS = new Set(['com.apple.quicktime.model', 'com.android.model', '\u00a9mod', 'mdln', 'auth']);
const MAKERS = /^(Apple|Google|Samsung)\b/i;
const MODELS = /^(iPhone|iPad|Pixel)\b|^SM-[A-Z]\d|^Galaxy ([A-Z]\d|Z |Note|Tab|XCover)/;

/**
 * Whether a phone's camera wrote these fields. `index` are the parts of the `moov` box, the tracks need
 * not be among them. Galaxys name no maker, but their model, or a field of Samsung's own.
 */
export function isPhoneCamera(index: Box[]): boolean {
  return fieldsOf(index).some(
    ([name, value]) =>
      (MAKER_FIELDS.has(name) && MAKERS.test(value)) ||
      (MODEL_FIELDS.has(name) && MODELS.test(value)) ||
      name.startsWith('com.samsung.android.')
  );
}

/** Galaxys give a recording of their screen the same fields as one of their camera, and say so at its end. */
export const isScreenRecording = (text: string): boolean =>
  text.includes('Samsung_Capture_Info') && text.includes('Screen recording');

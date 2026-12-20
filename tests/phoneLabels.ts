import { box, bytesOf } from './client/hugeFile.ts';

/** A label as phones write them into the header of a video: names and values side by side. */
export function labels(values: Record<string, string>): Uint8Array {
  const number = (n: number) => {
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setUint32(0, n);
    return bytes;
  };
  const names = Object.keys(values);
  const items = names.map((name, i) => {
    const item = box('item', box('data', number(1), 4, values[name]));
    item.set(number(i + 1), 4); // an item is named by the number of its key
    return item;
  });
  return box(
    'meta',
    box('hdlr', 8, 'mdta', 13),
    box('keys', 4, number(names.length), ...names.map((name) => box('mdta', name))),
    box('ilst', ...items)
  );
}

const ftyp = box('ftyp', 'isom', 4);
/** A video file with this in its index. Phones put the index behind the pictures. */
const video = (...index: Uint8Array[]) => bytesOf(ftyp, box('mdat', 4000), box('moov', box('mvhd', 100), ...index));
/** The track, and the name of the program that wrote it. */
const track = (writer: string) => box('trak', box('mdia', box('hdlr', 8, 'vide', 12, `${writer}\0`)));
const ENGLISH = [0x15, 0xc7];
const FRENCH = [0x1a, 0x41]; // reads as a letter when taken for text
/** Text as 3GPP files have it: version, language, text. */
const text3gp = (name: string, text: string, language = ENGLISH) => box(name, 4, new Uint8Array(language), `${text}\0`);
/** Text as QuickTime files have it: length, language, text. */
const textQt = (name: string, text: string, language = ENGLISH) => {
  const entry = box(name, 4, text);
  entry.set([0xa9], 4);
  entry.set([0, text.length, ...language], 8);
  return entry;
};

/** The fields an iPhone's camera writes. */
export const IPHONE = { 'com.apple.quicktime.make': 'Apple', 'com.apple.quicktime.model': 'iPhone 15', 'com.apple.quicktime.software': '18.1' };
const PIXEL = { 'com.android.manufacturer': 'Google', 'com.android.model': 'Pixel 9a' };
const GALAXY = { 'com.android.version': '15', 'com.samsung.android.utc_offset': '+0100' };
/** Where ffmpeg puts the same fields, and with it every app that edits with it. */
const packedAgain = (values: Record<string, string>) => box('udta', box('meta', 4, labels(values).subarray(8)));
/** What Samsung's phones append to the file. */
const samsungTrailer = (info: string) => box('sefd', `Samsung_Capture_Info${info}`, 'SEFHSEFT');

/** The files phones, sites and apps make, reduced to the fields that say where a video is from. */
export const VIDEOS: [what: string, file: Uint8Array, isAllowed: boolean][] = [
  ['an iPhone', video(track('Core Media Video'), labels(IPHONE)), true],
  ['an iPhone, converted to MP4 by the phone', video(track('Core Media Video'), box('udta', textQt('xmak', 'Apple'), textQt('xmod', 'iPhone 15'))), true],
  ['a Pixel', video(track('VideoHandle'), labels({ 'com.android.version': '15', 'com.android.capture.fps': '30', ...PIXEL })), true],
  ['a Pixel that does not write its picture rate', video(track('VideoHandle'), labels(PIXEL)), true],
  ['a Pixel that writes nothing but its picture rate', video(track('VideoHandle'), labels({ 'com.android.capture.fps': '30' })), true],
  ['a Pixel whose video went through a program of Google', video(track('ISO Media file produced by Google Inc.'), labels(PIXEL)), true],
  ['a Pixel, trimmed by an app that edits with ffmpeg', video(track('VideoHandler'), packedAgain(PIXEL)), true],
  ['a Galaxy, trimmed by an app that edits with ffmpeg', video(track('VideoHandler'), packedAgain(GALAXY)), true],
  ['a Galaxy', video(track('VideoHandle'), labels(GALAXY), box('udta', text3gp('auth', 'Galaxy S23'), box('smta', 4, box('mdln', 'SM-S911B\0')))), true],
  ['a Galaxy that names only its model', video(track('VideoHandle'), labels({ 'com.android.version': '13' }), box('udta', box('smta', 4, box('mdln', 'SM-A136U\0')))), true],
  ['a Galaxy that names only its series', video(track('VideoHandle'), box('udta', text3gp('auth', 'Galaxy A54 5G'))), true],
  ['a Galaxy set to French', video(track('VideoHandle'), box('udta', text3gp('auth', 'Galaxy A54 5G', FRENCH))), true],
  ['an iPhone set to French, converted to MP4 by the phone', video(track('Core Media Video'), box('udta', textQt('xmod', 'iPhone 15', FRENCH))), true],

  ['YouTube', video(track('ISO Media file produced by Google Inc. Created on: 12/01/2026.')), false],
  ['YouTube, packed again by a download tool', video(track('ISO Media file produced by Google Inc.'), box('udta', box('meta', 4, box('hdlr', 25), box('ilst', textQt('xtoo', 'Lavf61.7.100'))))), false],
  ['YouTube, with its title', video(track('VideoHandler'), box('udta', box('meta', 4, box('ilst', textQt('xnam', 'Google Pixel 9 and Samsung Galaxy S25 compared'))))), false],
  ['TikTok', video(track('VideoHandler'), box('udta', textQt('xcmt', 'vid:v12044gd0000'), textQt('xtoo', 'Lavf58.76.100'))), false],
  ['Instagram', video(track('VideoHandler')), false],
  ['WhatsApp', video(track('VideoHandle'), labels({ 'com.android.version': '15' })), false],
  ['the screen of an iPhone', video(track('Core Media Video'), labels({ 'com.apple.quicktime.author': 'ReplayKitRecording', 'com.apple.quicktime.software': '18.1' })), false],
  ['the screen of an Android phone', video(track('VideoHandle'), labels({ 'com.android.version': '15' })), false],
  ['the screen of a Galaxy', bytesOf(video(track('VideoHandle'), labels(GALAXY), box('udta', text3gp('auth', 'Galaxy S23'))), samsungTrailer('Screen recording')), false],
  ['a film about a galaxy', video(track('VideoHandler'), box('udta', text3gp('auth', 'Galaxy Quest'))), false],
];

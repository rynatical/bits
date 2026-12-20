import { box } from './client/hugeFile.ts';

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

/** The fields an iPhone's camera writes. */
export const IPHONE = { 'com.apple.quicktime.make': 'Apple', 'com.apple.quicktime.model': 'iPhone 15', 'com.apple.quicktime.software': '18.1' };

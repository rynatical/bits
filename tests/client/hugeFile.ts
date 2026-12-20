/** One box of an MP4 or MOV file. */
export function box(name: string, ...content: (Uint8Array | string | number)[]): Uint8Array {
  // A number stands for that many empty bytes.
  const parts = content.map((c) =>
    typeof c === 'string' ? new TextEncoder().encode(c) : typeof c === 'number' ? new Uint8Array(c) : c
  );
  const size = 8 + parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(size);
  new DataView(out.buffer).setUint32(0, size);
  out.set(new TextEncoder().encode(name), 4);
  let at = 8;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export const bytesOf = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

/**
 * A file far too big to build: empty, except for the given start and end. It counts what is read,
 * and reading it whole is an error, as it would be on a phone.
 */
export function hugeFile(size: number, start: Uint8Array, end = new Uint8Array(0), type = 'video/quicktime') {
  const seen = { bytes: 0, reads: 0 };
  const whole = () => {
    throw new Error('the whole file was read into memory');
  };
  const file = {
    name: 'IMG_0001.MOV',
    size,
    type,
    arrayBuffer: whole,
    text: whole,
    stream: whole,
    slice: (from = 0, to = size) => {
      const length = Math.max(0, Math.min(to, size) - from);
      if (length > 4 * 1024 * 1024) whole();
      seen.bytes += length;
      seen.reads++;
      const out = new Uint8Array(length);
      const copy = (part: Uint8Array, at: number) => {
        const first = Math.max(from, at);
        const last = Math.min(from + length, at + part.length);
        if (last > first) out.set(part.subarray(first - at, last - at), first - from);
      };
      copy(start, 0);
      copy(end, size - end.length);
      return new Blob([out], { type });
    },
  };
  return { file: file as unknown as File, seen };
}

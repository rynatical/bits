/** A run of characters that a link can consist of. Spaces, quotes, <> and emoji end it. */
const RUN = /[\p{L}\p{M}\p{N}\p{Cf}!#$%&()*+,\-./:;=?@\uff20[\]~_'|\\^`{}]+/gu;
/** Where in such a run a link begins: at https://, at www. or at a domain with a path or ?a=b behind it. */
const LINK_START = /[a-z\d]:\/\/|(?:^|[^\p{L}\p{N}])www\.|[\p{L}\p{N}]\.\p{L}{2,}(?::\d+)?(?:\/|\?[\w-]+=)/iu;
const DOMAIN = /^(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}/u;

/** Small letters without their accents, as handles are written */
const plain = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

/**
 * Splits a text at every @handle. What merely contains one stays as it is: a longer word, an email
 * address, a link. The server tells the people named by the same rule, see findWritten in
 * server/handles.ts: whoever is told is marked here, and nobody else.
 */
export function splitAtHandles(text: string): Array<{ text: string; handle?: string }> {
  const parts: Array<{ text: string; handle?: string }> = [];
  let done = 0;
  for (const run of text.matchAll(RUN)) {
    const link = run[0].search(LINK_START);
    for (const found of run[0].matchAll(/[@\uff20]([\p{Script=Latin}\p{M}\d_]{2,})/gu)) {
      const before = run[0].slice(0, found.index);
      const after = run[0].slice(found.index + found[0].length);
      // "https://pics.example/a,@ben" is rather two things
      if (link >= 0 && link < found.index && !/[),;!]$/.test(before)) continue;
      const isAddress = /[\p{L}\p{N}_+]$/u.test(before) ? DOMAIN.test(found[1] + after) : /^@/.test(after) && DOMAIN.test(after.slice(1));
      if (isAddress || /[\p{L}\p{N}_]$/u.test(plain(before))) continue;
      const start = run.index + found.index;
      parts.push({ text: text.slice(done, start) }, { text: found[0], handle: plain(found[1]) });
      done = start + found[0].length;
    }
  }
  parts.push({ text: text.slice(done) });
  return parts;
}

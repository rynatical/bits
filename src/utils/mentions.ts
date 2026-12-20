const LINK = /:\/\/|^\W*(?:www\.|(?:[a-z0-9-]+\.)+[a-z]{2,}[/?#:])/i;
const IN_A_WORD_BEFORE = /[\p{L}\p{M}\p{N}_]$/u;
const GOES_ON = /^(?:[\p{L}\p{M}\p{N}_@]|[-.][\p{L}\p{N}])/u;

/**
 * Splits a text at everything that is exactly an @handle. What merely contains one stays as it is:
 * a longer word, an email address, a link.
 */
export function splitAtHandles(text: string): Array<{ text: string; handle?: string }> {
  const parts: Array<{ text: string; handle?: string }> = [];
  let done = 0;
  for (const word of text.matchAll(/\S+/g)) {
    if (LINK.test(word[0])) continue;
    for (const found of word[0].matchAll(/@([a-z0-9_]{2,})/gi)) {
      const end = found.index + found[0].length;
      if (IN_A_WORD_BEFORE.test(word[0].slice(0, found.index)) || GOES_ON.test(word[0].slice(end))) continue;
      parts.push({ text: text.slice(done, word.index + found.index) }, { text: found[0], handle: found[1].toLowerCase() });
      done = word.index + end;
    }
  }
  parts.push({ text: text.slice(done) });
  return parts;
}

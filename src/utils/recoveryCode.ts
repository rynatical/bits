const DASHED_IN_TEXT =
  /\bBITS\s*[-\u2010-\u2015\u2212]\s*([A-Za-z0-9]{4})\s*[-\u2010-\u2015\u2212]\s*([A-Za-z0-9]{4})\s*[-\u2010-\u2015\u2212]\s*([A-Za-z0-9]{4})\s*[-\u2010-\u2015\u2212]\s*([A-Za-z0-9]{4})(?![A-Za-z0-9])/gi;

const SOLID_IN_TEXT =
  /\bBITS([A-Za-z0-9]{4})([A-Za-z0-9]{4})([A-Za-z0-9]{4})([A-Za-z0-9]{4})(?![A-Za-z0-9])/gi;

const SEPARATED_IN_TEXT =
  /\bBITS[\s\-\u2010-\u2015\u2212]+([A-Za-z0-9]{4})[\s\-\u2010-\u2015\u2212]+([A-Za-z0-9]{4})[\s\-\u2010-\u2015\u2212]+([A-Za-z0-9]{4})[\s\-\u2010-\u2015\u2212]+([A-Za-z0-9]{4})(?![A-Za-z0-9])/gi;

const formatGroups = (a: string, b: string, c: string, d: string) =>
  `BITS-${a}-${b}-${c}-${d}`.toUpperCase();

function lastMatch(text: string, pattern: RegExp): string | null {
  let last: RegExpExecArray | null = null;
  for (const match of text.matchAll(pattern)) last = match;
  return last ? formatGroups(last[1], last[2], last[3], last[4]) : null;
}

function formatCompact(text: string): string | null {
  const compact = text.replace(/[\s\-\u2010-\u2015\u2212]+/g, '');
  const match = compact.match(/^(?:BITS)?([A-Za-z0-9]{4})([A-Za-z0-9]{4})([A-Za-z0-9]{4})([A-Za-z0-9]{4})$/i);
  return match ? formatGroups(match[1], match[2], match[3], match[4]) : null;
}

/**
 * Finds a BITS recovery code inside any pasted string (including "Copy Code for Notes" text,
 * lowercase, spaces, Unicode dashes, zero-width chars, or missing dashes) and formats it as
 * BITS-XXXX-XXXX-XXXX-XXXX. Returns null if no complete recovery code is present.
 */
export function extractRecoveryCode(raw: string): string | null {
  const text = raw.replace(/[\u200B-\u200D\uFEFF]/g, '');

  const found =
    lastMatch(text, DASHED_IN_TEXT) ??
    lastMatch(text, SOLID_IN_TEXT) ??
    lastMatch(text, SEPARATED_IN_TEXT);
  if (found) return found;

  const colon = text.lastIndexOf(':');
  if (colon !== -1) {
    const afterColon = formatCompact(text.slice(colon + 1));
    if (afterColon) return afterColon;
  }

  return formatCompact(text);
}

/** Returns the formatted recovery code if one is found in `raw`, otherwise leaves `raw` untouched for typing. */
export function cleanRecoveryCode(raw: string): string {
  return extractRecoveryCode(raw) ?? raw;
}

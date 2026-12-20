const KEY = 'bits.recoveryCode';

/** As the server writes it, however it was typed. */
const plain = (handle: string) => handle.trim().toLowerCase().replace(/^@+/, '');

/** missing: a new one was made and never saved. unsure: the old one may not work any more. */
export type CodeTrouble = 'missing' | 'unsure';

/** Remembers on this phone that somebody has no recovery code they could use. Never the code itself. */
export function noteCodeTrouble(handle: string, trouble: CodeTrouble) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ handle: plain(handle), trouble }));
  } catch {
    // Not allowed here: then there is no reminder
  }
}

export function codeIsSaved() {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    // It was never written either
  }
}

export function codeTroubleOf(handle: string): CodeTrouble | null {
  try {
    const noted = JSON.parse(window.localStorage.getItem(KEY) ?? 'null') as { handle: string; trouble: CodeTrouble } | null;
    return noted?.handle === plain(handle) ? noted.trouble : null;
  } catch {
    return null;
  }
}

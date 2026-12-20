import { BitsApiError } from '../api/client';

/** What went wrong, in words for the person holding the phone. */
export function plainError(err: unknown): string {
  if (err instanceof BitsApiError) {
    if (err.code === 'SERVER_RESTARTING') return 'bits is restarting. Try again in a moment.';
    if (err.status === 401) return 'You are signed out. Sign in again.';
    if (err.status < 500) return err.message;
  }
  // fetch reports a missing connection as a TypeError
  if (err instanceof TypeError) return 'No connection. Check your internet and try again.';
  return 'Something went wrong. Try again.';
}

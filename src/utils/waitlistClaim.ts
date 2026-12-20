const STORAGE_KEY = 'bits_waitlist_claim_v1';

/** Kept on this phone after joining the waitlist: proof of who invited the person, used at sign-up. */
export interface WaitlistClaim {
  claimToken: string;
  appleIdEmail?: string;
  inviterName?: string;
  inviterHandle?: string;
}

export function readWaitlistClaim(): WaitlistClaim | null {
  try {
    const claim = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? 'null') as WaitlistClaim | null;
    return claim?.claimToken ? claim : null;
  } catch {
    return null;
  }
}

export function saveWaitlistClaim(claim: WaitlistClaim): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(claim));
  } catch {
    // private mode or full storage: the invite link still works
  }
}

export function clearWaitlistClaim(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // nothing was stored
  }
}

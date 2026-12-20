import { SetStateAction, useCallback, useRef, useState } from 'react';
import { clearAllPostDrafts, openPostDrafts } from './postDrafts';

const PREFIX = 'bits.unsent:';

/** What somebody has written and not sent. It survives closing the app, and goes when the account signs out. */
const drafts = new Map<string, unknown>();
let account: string | null = null;

const onPhone = (then: (storage: Storage) => void) => {
  try {
    then(window.localStorage);
  } catch {
    // No room or not allowed: then it is kept for as long as the app is open
  }
};

/** Brings back what this account left unsent here. What any other account left is removed, unread. */
export function openDrafts(accountId: string) {
  drafts.clear();
  account = accountId;
  const mine = `${PREFIX}${accountId}:`;
  onPhone((storage) => {
    for (const name of Object.keys(storage).filter((key) => key.startsWith(PREFIX))) {
      if (!name.startsWith(mine)) {
        storage.removeItem(name);
        continue;
      }
      try {
        drafts.set(name.slice(mine.length), JSON.parse(storage.getItem(name)!));
      } catch {
        storage.removeItem(name);
      }
    }
  });
  void openPostDrafts(accountId);
}

export function clearDrafts() {
  drafts.clear();
  account = null;
  onPhone((storage) => {
    for (const name of Object.keys(storage)) if (name.startsWith(PREFIX)) storage.removeItem(name);
  });
  void clearAllPostDrafts();
}

export const currentDraftAccount = (): string | null => account;

export const getDraft = (key: string): unknown => drafts.get(key);
export const draftKeys = (): string[] => [...drafts.keys()];

/** undefined throws it away. */
export function setDraft(key: string, value: unknown) {
  if (value === undefined) drafts.delete(key);
  else drafts.set(key, value);
  if (account === null) return;
  const name = `${PREFIX}${account}:${key}`;
  onPhone((storage) => (value === undefined ? storage.removeItem(name) : storage.setItem(name, JSON.stringify(value))));
}

/** State that is still there when the same screen opens again. */
export function useDraft<T>(key: string, empty: T): [T, (next: SetStateAction<T>) => void] {
  const [value, setValue] = useState<T>(() => (drafts.has(key) ? (drafts.get(key) as T) : empty));
  const latest = useRef(value);
  const emptyRef = useRef(empty);

  const update = useCallback(
    (next: SetStateAction<T>) => {
      latest.current = next instanceof Function ? next(latest.current) : next;
      setDraft(key, latest.current === emptyRef.current ? undefined : latest.current);
      setValue(latest.current);
    },
    [key]
  );
  return [value, update];
}

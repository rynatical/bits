import React, { useRef, useState } from 'react';
import { Loader2, LucideIcon } from 'lucide-react';
import { BitsApiError } from '../api/client';
import { plainError } from '../utils/plainError';
import { playSoftTap } from '../utils/sound';
import { ConfirmDialog, ErrorNote } from './ConfirmDialog';
import { Sheet } from './Sheet';

export interface MenuAction {
  label: string;
  icon: LucideIcon;
  /** Red, for a step towards something that cannot be brought back */
  danger?: boolean;
  /** Asks this first, and makes the action red */
  ask?: { title: string; text: string; button: string };
  /** The menu closes when this is done. Return "stay" to keep it open. */
  run: () => Promise<'stay' | void> | 'stay' | void;
}

/** What can be done with one thing: a post, a comment, a friend. */
export const ItemMenu: React.FC<{
  title: string;
  actions: MenuAction[];
  onClose: () => void;
  /** Above the actions */
  children?: React.ReactNode;
}> = ({ title, actions, onClose, children }) => {
  const [asking, setAsking] = useState<MenuAction | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);

  if (asking?.ask) {
    return (
      <ConfirmDialog
        title={asking.ask.title}
        text={asking.ask.text}
        confirmLabel={asking.ask.button}
        onConfirm={async () => void (await asking.run())}
        onClose={onClose}
      />
    );
  }

  const choose = async (action: MenuAction) => {
    if (busy.current) return;
    playSoftTap();
    if (action.ask) {
      setAsking(action);
      return;
    }
    busy.current = true;
    setRunning(action.label);
    setError(null);
    try {
      if ((await action.run()) !== 'stay') onClose();
    } catch (err) {
      setError(plainError(err));
    } finally {
      busy.current = false;
      setRunning(null);
    }
  };

  return (
    <Sheet title={title} onClose={onClose}>
      <div className="pb-2 space-y-3">
        {children}
        {error && <ErrorNote>{error}</ErrorNote>}
        <div className="ios-card rounded-[22px] overflow-hidden divide-y divide-[var(--separator)]">
          {actions.map((action) => (
            <button
              key={action.label}
              type="button"
              onClick={() => void choose(action)}
              className={`w-full h-14 px-4 flex items-center gap-3 text-left text-[15px] font-semibold active:bg-[var(--bg-secondary)] cursor-pointer ${
                action.ask || action.danger ? 'text-[var(--danger)]' : 'text-[var(--label-primary)]'
              }`}
            >
              {running === action.label ? (
                <Loader2 className="w-5 h-5 animate-spin" aria-hidden />
              ) : (
                <action.icon
                  className={`w-5 h-5 ${action.ask || action.danger ? '' : 'text-[var(--warm-accent)]'}`}
                  aria-hidden
                />
              )}
              {action.label}
            </button>
          ))}
        </div>
      </div>
    </Sheet>
  );
};

/** Deleting something that is already gone, say from another device, has worked as far as anyone can tell. */
export async function alreadyGoneIsFine<T>(request: Promise<T>): Promise<T | undefined> {
  try {
    return await request;
  } catch (err) {
    if (err instanceof BitsApiError && err.status === 404) return undefined;
    throw err;
  }
}

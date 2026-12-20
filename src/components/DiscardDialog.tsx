import React, { useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { ConfirmDialog } from './ConfirmDialog';

export interface Question {
  title?: string;
  text: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Red, for anything that cannot be brought back. */
  danger?: boolean;
  onConfirm: () => Promise<unknown> | void;
}

/** The question before something unsaved is lost. `onKeep` is for a second button that does more than staying here. */
export const DiscardDialog: React.FC<Question & { onCancel: () => void; onKeep?: () => void }> = ({
  title = 'Discard this?',
  confirmLabel = 'Discard',
  cancelLabel = 'Keep editing',
  onCancel,
  ...question
}) => <ConfirmDialog title={title} confirmLabel={confirmLabel} cancelLabel={cancelLabel} onClose={onCancel} {...question} />;

/** Leaves at once when there is nothing to lose, otherwise asks first. Render `question` anywhere in the sheet. */
export function useAskBeforeLeaving(
  somethingToLose: boolean,
  text: string,
  cancelLabel?: string
): {
  leave: (go: () => void) => void;
  question: React.ReactNode;
} {
  const [pending, setPending] = useState<(() => void) | null>(null);
  return {
    leave: (go) => (somethingToLose ? setPending(() => go) : go()),
    question: (
      <AnimatePresence>
        {pending && (
          <DiscardDialog
            text={text}
            cancelLabel={cancelLabel}
            onCancel={() => setPending(null)}
            onConfirm={() => {
              setPending(null);
              pending();
            }}
          />
        )}
      </AnimatePresence>
    ),
  };
}

import React, { useCallback, useRef, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { AlreadyOut, WhatToDo } from '../utils/lostPosts';
import { DiscardDialog } from './DiscardDialog';

/** What the person reads when an earlier version of what they send turns out to be posted already. */
function wordsFor({ name, changed, wordsThen, wordsNow }: AlreadyOut) {
  if (changed === 'more') {
    const send = name === 'reply' ? 'send' : 'post';
    const under = name === 'reply' ? '' : ', with the comments under it,';
    return {
      text: `Your ${name} went out the first time, as it was before you changed it. You can delete that one${under} and ${send} this one. If you keep it, this one isn't ${name === 'reply' ? 'sent' : 'posted'}.`,
      confirmLabel: `Delete it and ${send} this one`,
      cancelLabel: 'Keep the first one',
      danger: true,
      choice: 'instead' as const,
    };
  }
  const words = name === 'Talk' ? 'words' : 'caption';
  const seen = wordsThen ? `with the old ${words}` : name === 'Talk' ? 'without words' : 'without a caption';
  return {
    text: `Your ${name} went out the first time. Friends see it ${seen}.`,
    confirmLabel: `${!wordsThen ? 'Add' : !wordsNow ? 'Remove' : 'Change'} the ${words}`,
    cancelLabel: 'Leave it as it is',
    danger: false,
    choice: 'words' as const,
  };
}

/** Asks over everything what to do about it. Render `question` in the app's outer layer. */
export function useAlreadyPosted() {
  const [out, setOut] = useState<AlreadyOut | null>(null);
  const answer = useRef<((choice: WhatToDo) => void) | null>(null);

  const choose = useCallback((choice: WhatToDo) => {
    setOut(null);
    answer.current?.(choice);
    answer.current = null;
  }, []);
  const ask = useCallback(
    (what: AlreadyOut) =>
      new Promise<WhatToDo>((resolve) => {
        answer.current = resolve;
        setOut(what);
      }),
    []
  );
  /** Nobody is there to answer any more, such as after signing out. */
  const callOff = useCallback(() => choose('back'), [choose]);

  const { choice, ...texts } = out ? wordsFor(out) : { choice: null, text: '' };
  return {
    ask,
    callOff,
    question: (
      <AnimatePresence>
        {out && choice && (
          <DiscardDialog
            key="already-posted"
            title="Already posted"
            {...texts}
            onConfirm={() => choose(choice)}
            onKeep={() => choose('leave')}
            onCancel={() => choose('back')}
          />
        )}
      </AnimatePresence>
    ),
  };
}

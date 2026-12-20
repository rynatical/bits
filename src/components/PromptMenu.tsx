import React from 'react';
import { Trash2 } from 'lucide-react';
import { bitsApi } from '../api/client';
import { alreadyGoneIsFine, ItemMenu } from './ItemMenu';

interface PromptMenuProps {
  /** Your own answer, with whether the 10 minutes still run, or your own photo or video reply */
  item: { kind: 'answer'; id: string; timeLeft: boolean } | { kind: 'reply'; id: string };
  onClose: () => void;
  onDeleted: (id: string, result: { canAnswerAgain: boolean }) => void;
}

export const PromptMenu: React.FC<PromptMenuProps> = ({ item, onClose, onDeleted }) => {
  const isAnswer = item.kind === 'answer';
  return (
    <ItemMenu
      title={isAnswer ? 'Your answer' : 'Your reply'}
      onClose={onClose}
      actions={[
        {
          label: isAnswer ? 'Delete answer' : 'Delete reply',
          icon: Trash2,
          ask: {
            title: isAnswer ? 'Delete your answer?' : 'Delete your reply?',
            text: !isAnswer
              ? "It disappears for everyone. You can't undo this."
              : `It disappears for everyone, with the replies to it. ${
                  item.timeLeft
                    ? 'You can answer again while the time is still running.'
                    : "The time is up, so you can't answer again."
                }`,
            button: 'Delete',
          },
          run: async () => {
            if (isAnswer) {
              const res = await alreadyGoneIsFine(bitsApi.deletePromptAnswer(item.id));
              onDeleted(item.id, { canAnswerAgain: res?.canAnswerAgain ?? item.timeLeft });
            } else {
              await alreadyGoneIsFine(bitsApi.deletePromptReply(item.id));
              onDeleted(item.id, { canAnswerAgain: false });
            }
          },
        },
      ]}
    />
  );
};

import React from 'react';
import { Trash2 } from 'lucide-react';
import { bitsApi } from '../api/client';
import { Reply } from '../types';
import { alreadyGoneIsFine, ItemMenu } from './ItemMenu';

interface CommentMenuProps {
  postId: string;
  comment: Reply;
  myId: string;
  onClose: () => void;
  /** `commentCount` is missing when the comment was already gone. */
  onDeleted: (commentId: string, commentCount?: number) => void;
}

/** The menu of your own comment. Comments of others have none, also under your own post. */
export const CommentMenu: React.FC<CommentMenuProps> = ({ postId, comment, myId, onClose, onDeleted }) => {
  if (comment.authorId !== myId) return null;
  return (
    <ItemMenu
      title="Your comment"
      onClose={onClose}
      actions={[
        {
          label: 'Delete comment',
          icon: Trash2,
          ask: {
            title: 'Delete your comment?',
            text: "It disappears for everyone. Replies to it stay. You can't undo this.",
            button: 'Delete',
          },
          run: async () => {
            const res = await alreadyGoneIsFine(bitsApi.deleteComment(postId, comment.id));
            onDeleted(comment.id, res?.commentCount);
          },
        },
      ]}
    />
  );
};

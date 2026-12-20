import React from 'react';
import { Trash2 } from 'lucide-react';
import { bitsApi } from '../api/client';
import { Reply } from '../types';
import { alreadyGoneIsFine, ItemMenu } from './ItemMenu';

interface CommentMenuProps {
  postId: string;
  comment: Reply;
  /** First name of who wrote it, or null when you did. Only the author of the post may delete comments of others. */
  authorName: string | null;
  onClose: () => void;
  /** `commentCount` is missing when the comment was already gone. */
  onDeleted: (commentId: string, commentCount?: number) => void;
}

export const CommentMenu: React.FC<CommentMenuProps> = ({ postId, comment, authorName, onClose, onDeleted }) => (
  <ItemMenu
    title={authorName ? `${authorName}'s comment` : 'Your comment'}
    onClose={onClose}
    actions={[
      {
        label: 'Delete comment',
        icon: Trash2,
        ask: {
          title: authorName ? `Delete ${authorName}'s comment?` : 'Delete your comment?',
          text: `It disappears for everyone. Replies to it stay.${authorName ? ` ${authorName} is not told.` : ''}`,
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

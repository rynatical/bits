import React, { useState } from 'react';
import { Download, Pencil, Trash2 } from 'lucide-react';
import { bitsApi } from '../api/client';
import { FeedPost, SentPost } from '../types';
import { useSaveToPhone } from '../utils/useSaveToPhone';
import { EditPostSheet } from './EditPostSheet';
import { alreadyGoneIsFine, ItemMenu, MenuAction } from './ItemMenu';

interface PostMenuProps {
  post: FeedPost;
  onClose: () => void;
  /** The post as the server has it now. It comes without loaded comments: keep the ones on screen. */
  onEdited: (post: SentPost) => void;
  onDeleted: (postId: string) => void;
  onShowToast: (message: string) => void;
}

/** The menu of your own post: change the words, save it to the phone, delete it. */
export const PostMenu: React.FC<PostMenuProps> = ({ post, onClose, onEdited, onDeleted, onShowToast }) => {
  const [editing, setEditing] = useState(false);
  const isTalk = post.type === 'discussion';
  const noun = isTalk ? 'Talk' : post.videoUrl || post.type !== 'photo' ? 'video' : 'photo';
  const mediaUrl = isTalk ? undefined : noun === 'video' ? post.videoUrl : post.mediaUrl;
  const { ready, save } = useSaveToPhone(mediaUrl, post.createdAt);
  if (!post.isOwnPost) return null;
  if (editing) return <EditPostSheet post={post} onClose={onClose} onEdited={onEdited} />;

  const comments = post.commentCount ?? 0;

  const saveCopy = async (): Promise<'stay' | void> => {
    const result = await save();
    if (result === 'tap-again') return 'stay';
    if (result === 'saved') onShowToast(noun === 'video' ? 'Video saved' : 'Photo saved');
  };

  const actions: MenuAction[] = [
    {
      label: isTalk ? (post.text ? 'Edit text' : 'Add text') : post.caption ? 'Edit caption' : 'Add a caption',
      icon: Pencil,
      run: () => {
        setEditing(true);
        return 'stay';
      },
    },
    ...(mediaUrl
      ? [{ label: ready ? `${noun === 'video' ? 'Video' : 'Photo'} is ready, tap to save` : `Save ${noun}`, icon: Download, run: saveCopy }]
      : []),
    {
      label: `Delete ${noun}`,
      icon: Trash2,
      ask: {
        title: `Delete this ${noun}?`,
        text: `It disappears for everyone${
          comments > 0 ? `, with its ${comments === 1 ? 'comment' : `${comments} comments`}` : ''
        }. You can't undo this.`,
        button: 'Delete',
      },
      run: async () => {
        await alreadyGoneIsFine(bitsApi.deletePost(post.id));
        onDeleted(post.id);
      },
    },
  ];
  return <ItemMenu title={`Your ${noun}`} actions={actions} onClose={onClose} />;
};

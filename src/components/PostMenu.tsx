import React, { useState } from 'react';
import { Download, Pencil, Trash2 } from 'lucide-react';
import { bitsApi } from '../api/client';
import { FeedPost } from '../types';
import { fetchForSaving, saveToPhone } from '../utils/saveToPhone';
import { EditPostSheet } from './EditPostSheet';
import { alreadyGoneIsFine, ItemMenu, MenuAction } from './ItemMenu';

interface PostMenuProps {
  post: FeedPost;
  onClose: () => void;
  /** The post as the server has it now. It comes without loaded comments: keep the ones on screen. */
  onEdited: (post: FeedPost) => void;
  onDeleted: (postId: string) => void;
  onShowToast: (message: string) => void;
}

/** The menu of your own post: change the words, save it to the phone, delete it. */
export const PostMenu: React.FC<PostMenuProps> = ({ post, onClose, onEdited, onDeleted, onShowToast }) => {
  const [editing, setEditing] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  if (!post.isOwnPost) return null;
  if (editing) return <EditPostSheet post={post} onClose={onClose} onEdited={onEdited} />;

  const isTalk = post.type === 'discussion';
  const noun = isTalk ? 'Talk' : post.videoUrl || post.type !== 'photo' ? 'video' : 'photo';
  const mediaUrl = isTalk ? undefined : noun === 'video' ? post.videoUrl : post.mediaUrl;
  const comments = post.commentCount ?? 0;

  const save = async (): Promise<'stay' | void> => {
    const ready = file ?? (await fetchForSaving(mediaUrl!, post.createdAt));
    const result = await saveToPhone(ready);
    if (result === 'tap-again') {
      setFile(ready); // the next tap can open the share sheet at once
      return 'stay';
    }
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
      ? [{ label: file ? `${noun === 'video' ? 'Video' : 'Photo'} is ready, tap to save` : `Save ${noun}`, icon: Download, run: save }]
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

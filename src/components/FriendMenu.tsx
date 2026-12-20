import React from 'react';
import { UserMinus } from 'lucide-react';
import { bitsApi } from '../api/client';
import { Friend } from '../types';
import { alreadyGoneIsFine, ItemMenu } from './ItemMenu';

interface FriendMenuProps {
  friend: Friend;
  onClose: () => void;
  onRemoved: (friendId: string) => void;
}

export const FriendMenu: React.FC<FriendMenuProps> = ({ friend, onClose, onRemoved }) => (
  <ItemMenu
    title={friend.name}
    onClose={onClose}
    actions={[
      {
        label: `Remove ${friend.firstName}`,
        icon: UserMinus,
        ask: {
          title: `Remove ${friend.firstName} from your circle?`,
          text:
            `You and ${friend.firstName} stop seeing each other's posts, comments and answers right away. ` +
            `${friend.firstName} is not told. To be friends again, one of you has to send a new invite.`,
          button: 'Remove',
        },
        run: async () => {
          await alreadyGoneIsFine(bitsApi.removeFriend(friend.id));
          onRemoved(friend.id);
        },
      },
    ]}
  />
);

import React, { useState } from 'react';
import { UserMinus } from 'lucide-react';
import { bitsApi } from '../api/client';
import { Friend } from '../types';
import { Avatar } from './Avatar';
import { PrimaryButton } from './FormParts';
import { HoldButton } from './HoldButton';
import { alreadyGoneIsFine, ItemMenu } from './ItemMenu';
import { FriendPostsSwitch } from './NewPostSwitches';
import { Sheet } from './Sheet';

interface FriendMenuProps {
  friend: Friend;
  onClose: () => void;
  onRemoved: (friendId: string) => void;
}

/** The menu on a friend's profile. Removing somebody is possible, but takes more than a slip of the thumb. */
export const FriendMenu: React.FC<FriendMenuProps> = ({ friend, onClose, onRemoved }) => {
  const [removing, setRemoving] = useState(false);
  if (!removing) {
    return (
      <ItemMenu
        title={friend.name}
        onClose={onClose}
        actions={[
          {
            label: 'Remove from circle',
            icon: UserMinus,
            danger: true,
            run: () => {
              setRemoving(true);
              return 'stay';
            },
          },
        ]}
      >
        <FriendPostsSwitch friend={friend} />
      </ItemMenu>
    );
  }

  const name = friend.firstName;
  return (
    <Sheet title={`Remove ${name} from your circle?`} onClose={onClose}>
      <div className="pb-2 space-y-4">
        <div className="flex items-center gap-3 px-1">
          <Avatar friend={friend} size="lg" />
          <div className="min-w-0">
            <p className="text-[16px] font-semibold truncate">{friend.name}</p>
            <p className="text-[13px] text-[var(--label-secondary)] truncate">@{friend.handle}</p>
          </div>
        </div>
        <ul className="ios-card rounded-[22px] px-4 py-3.5 space-y-2.5 text-[14px] leading-relaxed">
          <li>You both stop seeing each other&apos;s posts, comments and Daily Prompt answers right away.</li>
          <li>What each of you shared is not deleted, only hidden from the other.</li>
          <li>
            What your activity lists say about each other is deleted, and so is your choice about notifications for{' '}
            {name}&apos;s posts.
          </li>
          <li>{name} is not told.</li>
          <li>
            A new invite connects you again, sent or scanned. Then you both see everything again. Old invites no longer
            work.
          </li>
        </ul>
        <PrimaryButton onClick={onClose}>Keep in circle</PrimaryButton>
        <HoldButton
          label={`Hold to remove ${name}`}
          hint="Keep holding to remove"
          word={friend.handle}
          shortLabel="Remove"
          onConfirm={async () => {
            await alreadyGoneIsFine(bitsApi.removeFriend(friend.id));
            onRemoved(friend.id);
          }}
        />
      </div>
    </Sheet>
  );
};

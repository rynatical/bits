// @vitest-environment jsdom
import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AnimatePresence, MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bitsApi } from '../../src/api/client.ts';
import { AuthenticityModal } from '../../src/components/AuthenticityModal.tsx';
import { CommentsSheet } from '../../src/components/CommentsSheet.tsx';
import { ComposeSheet } from '../../src/components/ComposeSheet.tsx';
import { ConfirmDialog } from '../../src/components/ConfirmDialog.tsx';
import { DiscardDialog } from '../../src/components/DiscardDialog.tsx';
import { EditAvatarSheet } from '../../src/components/EditAvatarSheet.tsx';
import { FriendMenu } from '../../src/components/FriendMenu.tsx';
import { NfcConnectSheet } from '../../src/components/NfcConnectSheet.tsx';
import { SettingsSheet } from '../../src/components/SettingsSheet.tsx';
import { Sheet } from '../../src/components/Sheet.tsx';
import { CommentOutbox } from '../../src/utils/commentOutbox.ts';
import { person } from './standIn.ts';

const kim = { ...person('kim', 'Kim'), name: 'Kim', metViaNfcDate: '', metContext: '', mutualFriendIds: [] } as never;
const nothing = () => {};
const never = () => new Promise<never>(() => {});

/** Everything that comes up from the bottom or asks something, with some words in it. */
const SHEETS: Record<string, [words: string | RegExp, (onClose: () => void) => React.ReactElement]> = {
  'a list or form': ['The words', (onClose) => <Sheet title="A sheet" onClose={onClose}>The words</Sheet>],
  'the menu of a friend': ['Kim', (onClose) => <FriendMenu friend={kim} onClose={onClose} onRemoved={nothing} />],
  comments: [
    'No comments yet',
    (onClose) => (
      <CommentsSheet
        postId="p1" outbox={new CommentOutbox()} authorFirstName="Kim" replies={[]} friendsMap={{}} currentUserId="sam"
        onClose={onClose} onSelectFriend={nothing} onDeleted={nothing} onShowToast={nothing}
      />
    ),
  ],
  'a new Talk': [
    'New Bit',
    (onClose) => (
      <ComposeSheet
        {...({ context: { mode: 'discussion' }, onPublishDiscussion: never, onPublishPhoto: never, onPublishVideoQuick: never,
          onOpenVideoStudio: nothing } as never as React.ComponentProps<typeof ComposeSheet>)}
        onClose={onClose}
      />
    ),
  ],
  invites: ['Add a Friend', (onClose) => <NfcConnectSheet onClose={onClose} onShowToast={nothing} />],
  settings: [
    'Preferences',
    (onClose) => (
      <SettingsSheet
        appearance="auto" friendsMap={{}} onOpenAccount={nothing} onChooseAppearance={nothing} onUpdateNotifPrefs={nothing}
        onExportAllData={nothing} onLogout={nothing} onShowToast={nothing} onClose={onClose}
        notifPrefs={{ replies: true, mentions: true, videoReplies: true, nfcConnects: true, dailyPrompt: true, newPosts: true }}
      />
    ),
  ],
  'your profile picture': ['Profile picture', (onClose) => <EditAvatarSheet person={kim} onClose={onClose} onSaved={nothing} />],
  'a question': [
    'It is gone then.',
    (onClose) => <ConfirmDialog title="Delete it?" text="It is gone then." confirmLabel="Delete" onConfirm={nothing} onClose={onClose} />,
  ],
  'why a photo cannot be used': [
    'Screenshots cannot be shared.',
    (onClose) => <AuthenticityModal state={{ phase: 'failed', reason: 'Screenshots cannot be shared.' }} onDismiss={onClose} />,
  ],
  'a question before something is lost': ["It isn't sent.", (onClose) => <DiscardDialog text="It isn't sent." onConfirm={nothing} onCancel={onClose} />],
};

beforeAll(() => {
  vi.useFakeTimers();
  MotionGlobalConfig.skipAnimations = true;
});
afterAll(() => {
  vi.useRealTimers();
  MotionGlobalConfig.skipAnimations = false;
});
beforeEach(() => {
  Element.prototype.scrollTo = vi.fn() as never;
  for (const ask of ['createNfcInvite', 'getNotifPrefs', 'getPushDevices'] as const) {
    vi.spyOn(bitsApi, ask).mockImplementation(never);
  }
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
/** What lies directly on the page around these words: the dark part over the rest of the app. */
const around = (words: string | RegExp) => {
  let part = screen.getByText(words);
  while (part.parentElement !== document.body) part = part.parentElement!;
  return part;
};

describe.each(Object.entries(SHEETS))('beside %s', (_what, [words, open]) => {
  it('the second half of a double tap does not close it again, and a tap after that does', async () => {
    const onClose = vi.fn();
    render(open(onClose));
    await wait(230); // the first half opened it, the second one lands where the dark part is by now
    fireEvent.click(around(words));
    await wait(400);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(around(words));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('is one dark part, over the whole app and above what else is open', () => {
    const { container } = render(open(nothing));
    expect(container).not.toContainElement(screen.getByText(words));
    expect(around(words)).toHaveClass('fixed', 'inset-0', 'z-[80]');
  });

  it('a tap inside does nothing', async () => {
    const onClose = vi.fn();
    render(open(onClose));
    await wait(1000);
    fireEvent.click(screen.getByText(words));
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('a question', () => {
  const Asking: React.FC<{ onYes: () => Promise<unknown> | void; danger?: boolean }> = ({ onYes, danger }) => {
    const [asked, setAsked] = useState(false);
    return (
      <>
        <button onClick={() => setAsked(true)}>ask</button>
        <AnimatePresence>
          {asked && <DiscardDialog text="It isn't sent." danger={danger} onConfirm={onYes} onCancel={() => setAsked(false)} />}
        </AnimatePresence>
      </>
    );
  };
  const button = (name: string) => screen.getByRole('button', { name });
  const ask = async (onYes: () => Promise<unknown> | void = nothing, danger?: boolean) => {
    render(<Asking onYes={onYes} danger={danger} />);
    button('ask').focus();
    fireEvent.click(button('ask'));
    await wait(20);
  };

  it('puts the focus on the answer that loses nothing, takes Escape for it, and gives the focus back', async () => {
    const onYes = vi.fn();
    await ask(onYes);
    expect(button('Keep editing')).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await wait(20);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(button('ask')).toHaveFocus();
    expect(onYes).not.toHaveBeenCalled();
  });

  it('answered with a quick double tap does it once, at once, and without a sign of waiting', async () => {
    const onYes = vi.fn();
    await ask(onYes);
    const yes = button('Discard');
    fireEvent.click(yes);
    expect(onYes).toHaveBeenCalledTimes(1);
    expect(yes.querySelector('svg')).toBeNull();
    fireEvent.click(yes);
    expect(onYes).toHaveBeenCalledTimes(1);
    await wait(20);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('is red only when something would be lost', async () => {
    await ask();
    expect(button('Discard')).toHaveClass('bg-[#c62828]');
    cleanup();
    await ask(nothing, false);
    expect(button('Discard')).not.toHaveClass('bg-[#c62828]');
  });
});

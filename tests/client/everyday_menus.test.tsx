// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bitsApi, BitsApiError } from '../../src/api/client.ts';
import { CommentMenu } from '../../src/components/CommentMenu.tsx';
import { FriendMenu } from '../../src/components/FriendMenu.tsx';
import { OpenInvitesSheet } from '../../src/components/OpenInvitesSheet.tsx';
import { PostMenu } from '../../src/components/PostMenu.tsx';
import { PromptMenu } from '../../src/components/PromptMenu.tsx';
import { FeedPost, Friend, Reply } from '../../src/types.ts';
import { fetchForSaving, saveToPhone } from '../../src/utils/saveToPhone.ts';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const tap = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const buttons = () => screen.getAllByRole('button').map((b) => b.textContent || b.getAttribute('aria-label'));

const photo: FeedPost = {
  id: 'post_1',
  authorId: 'ana',
  type: 'photo',
  timestamp: 'Just now',
  mediaUrl: '/media/a.jpg',
  caption: 'Teh view',
  commentCount: 2,
  replies: [],
  isOwnPost: true,
};
const talk: FeedPost = { ...photo, type: 'discussion', text: 'Hello', caption: undefined, mediaUrl: undefined, commentCount: 0 };

describe('PostMenu', () => {
  const open = (post: FeedPost) => {
    const on = { onClose: vi.fn(), onEdited: vi.fn(), onDeleted: vi.fn(), onShowToast: vi.fn() };
    return { ...render(<PostMenu post={post} {...on} />), ...on };
  };

  it('offers what fits the post, and nothing for a post of somebody else', () => {
    open(photo);
    expect(buttons()).toEqual(expect.arrayContaining(['Edit caption', 'Save photo', 'Delete photo']));
    cleanup();
    open({ ...photo, type: 'video', videoUrl: '/media/a.mp4', caption: undefined });
    expect(buttons()).toEqual(expect.arrayContaining(['Add a caption', 'Save video', 'Delete video']));
    cleanup();
    open(talk);
    expect(buttons()).toEqual(expect.arrayContaining(['Edit text', 'Delete Talk']));
    expect(screen.queryByRole('button', { name: /Save/ })).toBeNull();
    cleanup();
    expect(open({ ...photo, isOwnPost: false }).baseElement.textContent).toBe('');
  });

  it('deletes only after asking, and says what will happen', async () => {
    const remove = vi.spyOn(bitsApi, 'deletePost').mockResolvedValue({ ok: true });
    const { onDeleted, onClose } = open(photo);
    tap('Delete photo');
    const dialog = screen.getByRole('alertdialog', { name: 'Delete this photo?' });
    expect(dialog).toHaveTextContent("It disappears for everyone, with its 2 comments. You can't undo this.");
    expect(remove).not.toHaveBeenCalled();

    tap('Delete');
    tap(/Delet/); // a second tap while it is on its way
    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith('post_1'));
    expect(remove).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalled();
  });

  it('can be cancelled at the question', () => {
    const remove = vi.spyOn(bitsApi, 'deletePost');
    const { onClose } = open(photo);
    tap('Delete photo');
    tap('Cancel');
    expect(remove).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('stays open and explains when deleting fails', async () => {
    vi.spyOn(bitsApi, 'deletePost').mockRejectedValue(new TypeError('Failed to fetch'));
    const { onDeleted, onClose } = open(photo);
    tap('Delete photo');
    tap('Delete');
    expect(await screen.findByRole('alert')).toHaveTextContent('No connection. Check your internet and try again.');
    expect(onDeleted).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled();
  });

  it('treats a post that is already gone as deleted', async () => {
    vi.spyOn(bitsApi, 'deletePost').mockRejectedValue(new BitsApiError('Post not found', 404));
    const { onDeleted } = open(photo);
    tap('Delete photo');
    tap('Delete');
    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith('post_1'));
  });

  it('edits the caption, and keeps the new words when saving fails', async () => {
    const edit = vi.spyOn(bitsApi, 'editPost').mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const { onEdited, onClose } = open(photo);
    tap('Edit caption');
    const box = screen.getByRole('textbox', { name: 'Caption' });
    expect(box).toHaveValue('Teh view');
    fireEvent.change(box, { target: { value: 'a'.repeat(402) } }); // pasted, and nothing is cut off
    expect(box).toHaveValue('a'.repeat(402));
    expect(screen.getByText('2 characters too many')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.change(box, { target: { value: photo.caption ?? '' } });
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();

    fireEvent.change(box, { target: { value: 'The view' } });
    tap('Save');
    expect(await screen.findByRole('alert')).toHaveTextContent('No connection');
    expect(box).toHaveValue('The view');
    tap('Close');
    expect(screen.getByRole('alertdialog')).toHaveTextContent('They may not be saved.'); // nobody knows
    tap('Keep editing');

    const edited = { ...photo, caption: 'The view', editedAt: 5 };
    edit.mockResolvedValue({ post: edited });
    tap('Save');
    await waitFor(() => expect(onEdited).toHaveBeenCalledWith(edited));
    expect(edit).toHaveBeenLastCalledWith('post_1', { caption: 'The view' });
    expect(onClose).toHaveBeenCalled();
  });

  it('edits the text of a Talk, which cannot be left empty without a recording', () => {
    open(talk);
    tap('Edit text');
    const box = screen.getByRole('textbox', { name: 'Text' });
    fireEvent.change(box, { target: { value: 'a'.repeat(1150) } });
    expect(screen.getByText('50 characters left')).toBeInTheDocument();
    fireEvent.change(box, { target: { value: 'a'.repeat(1201) } });
    expect(screen.getByText('1 character too many')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.change(box, { target: { value: '  ' } });
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    cleanup();

    open({ ...talk, voiceMemo: { durationSec: 3, bars: [] } });
    tap('Edit text');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '' } });
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it('asks before throwing away changed words', () => {
    const { onClose } = open(photo);
    tap('Edit caption');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Something long' } });
    tap('Close');
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox')).toHaveValue('Something long');
    tap(/Discard/);
    expect(onClose).toHaveBeenCalled();
  });

  it('saves the photo to the phone', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Blob(['x'], { type: 'image/jpeg' }))));
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:1', revokeObjectURL: () => {} }));
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    const { onShowToast, onClose } = open(photo);
    tap('Save photo');
    await waitFor(() => expect(onShowToast).toHaveBeenCalledWith('Photo saved'));
    expect(fetch).toHaveBeenCalledWith('/media/a.jpg');
    expect(names).toEqual([expect.stringMatching(/^bits-.*\.jpg$/)]);
    expect(onClose).toHaveBeenCalled();
  });

  it('says so when the file cannot be fetched', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    open(photo);
    tap('Save photo');
    expect(await screen.findByRole('alert')).toHaveTextContent('No connection');
  });
});

describe('saveToPhone', () => {
  const file = new File(['x'], 'bits.jpg', { type: 'image/jpeg' });
  const iPhone = (share: (data: unknown) => Promise<void>) =>
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X)',
      platform: 'iPhone',
      maxTouchPoints: 5,
      canShare: () => true,
      share,
    });

  it('opens the share sheet on an iPhone, where only that can put a photo into Photos', async () => {
    const share = vi.fn(async () => {});
    iPhone(share);
    expect(await saveToPhone(file)).toBe('shared');
    expect(share).toHaveBeenCalledWith({ files: [file] });
  });

  it('is quiet when the share sheet is closed, and asks for another tap when the first one was too long ago', async () => {
    iPhone(() => Promise.reject(new DOMException('', 'AbortError')));
    expect(await saveToPhone(file)).toBe('cancelled');
    iPhone(() => Promise.reject(new DOMException('', 'NotAllowedError')));
    expect(await saveToPhone(file)).toBe('tap-again');
  });

  it('gives a file that was never uploaded a name the phone understands', async () => {
    const day = Date.UTC(2030, 0, 2);
    const named = async (url: string, type: string) => {
      vi.stubGlobal('fetch', async () => new Response(new Blob(['x'], { type }), { headers: { 'content-type': type } }));
      return (await fetchForSaving(url, day)).name;
    };
    expect(await named('data:image/jpeg;base64,/9j/real', 'image/jpeg')).toBe('bits-2030-01-02-00-00-00.jpg');
    expect(await named('blob:http://localhost/1234', 'video/webm;codecs=vp8')).toBe('bits-2030-01-02-00-00-00.webm');
    expect(await named('/media/0a1b.mov', 'video/quicktime')).toBe('bits-2030-01-02-00-00-00.mov');
  });
});

describe('CommentMenu', () => {
  const comment: Reply = { id: 'c1', authorId: 'ben', type: 'text', text: 'Hi', timestamp: 'Just now' };
  const open = (myId: string) => {
    const on = { onClose: vi.fn(), onDeleted: vi.fn() };
    render(<CommentMenu postId="post_1" comment={comment} myId={myId} {...on} />);
    return on;
  };

  it('deletes your own comment after asking', async () => {
    const remove = vi.spyOn(bitsApi, 'deleteComment').mockResolvedValue({ ok: true, commentCount: 4 });
    const { onDeleted } = open('ben');
    tap('Delete comment');
    expect(screen.getByRole('alertdialog', { name: 'Delete your comment?' })).toHaveTextContent('Replies to it stay.');
    tap('Delete');
    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith('c1', 4));
    expect(remove).toHaveBeenCalledWith('post_1', 'c1');
  });

  it('offers nothing for a comment of somebody else, not even greyed out', () => {
    open('ana');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText(/delete/i)).toBeNull();
  });
});

describe('PromptMenu', () => {
  const on = { onClose: vi.fn(), onDeleted: vi.fn() };

  it('says whether you can answer again', async () => {
    vi.spyOn(bitsApi, 'deletePromptAnswer').mockResolvedValue({ ok: true, canAnswerAgain: true });
    render(<PromptMenu item={{ kind: 'answer', id: 'pr_1', timeLeft: true }} {...on} />);
    tap('Delete answer');
    expect(screen.getByRole('alertdialog')).toHaveTextContent('You can answer again while the time is still running.');
    tap('Delete');
    await waitFor(() => expect(on.onDeleted).toHaveBeenCalledWith('pr_1', { canAnswerAgain: true }));
    cleanup();
    render(<PromptMenu item={{ kind: 'answer', id: 'pr_1', timeLeft: false }} {...on} />);
    tap('Delete answer');
    expect(screen.getByRole('alertdialog')).toHaveTextContent("The time is up, so you can't answer again.");
  });

  it('deletes a photo or video reply', async () => {
    const remove = vi.spyOn(bitsApi, 'deletePromptReply').mockResolvedValue({ ok: true });
    render(<PromptMenu item={{ kind: 'reply', id: 'pvr_1' }} {...on} />);
    tap('Delete reply');
    tap('Delete');
    await waitFor(() => expect(on.onDeleted).toHaveBeenCalledWith('pvr_1', { canAnswerAgain: false }));
    expect(remove).toHaveBeenCalledWith('pvr_1');
  });
});

describe('FriendMenu', () => {
  const ben = { id: 'ben', firstName: 'Ben', name: 'Ben Friend', handle: 'ben', initials: 'BF' } as Friend;
  const open = () => {
    const on = { onClose: vi.fn(), onRemoved: vi.fn() };
    vi.spyOn(bitsApi, 'getNotifPrefs').mockReturnValue(new Promise(() => {}));
    render(<FriendMenu friend={ben} {...on} />);
    tap('Remove from circle');
    return on;
  };
  const removeByTyping = () => {
    tap("Can't hold? Type instead");
    fireEvent.change(screen.getByLabelText('Type ben to confirm'), { target: { value: 'ben' } });
    tap('Remove');
  };

  it('says plainly what happens, and makes keeping the friend the main button', () => {
    const remove = vi.spyOn(bitsApi, 'removeFriend');
    const { onClose } = open();
    const sheet = screen.getByRole('dialog', { name: 'Remove Ben from your circle?' });
    for (const words of [
      'Ben Friend',
      "You both stop seeing each other's posts, comments and Daily Prompt answers right away.",
      'What each of you shared is not deleted, only hidden from the other.',
      "What your activity lists say about each other is deleted, and so is your choice about notifications for Ben's posts.",
      'Ben is not told.',
      'A new invite connects you again, sent or scanned. Then you both see everything again. Old invites no longer work.',
    ]) {
      expect(sheet).toHaveTextContent(words);
    }
    expect(sheet).not.toHaveTextContent(/nothing is deleted|you need to meet/i);
    tap('Hold to remove Ben');
    expect(screen.getByRole('status')).toHaveTextContent('Keep holding to remove');
    tap('Keep in circle');
    expect(onClose).toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it('removes the friend once it was meant, also when they are gone already', async () => {
    const remove = vi.spyOn(bitsApi, 'removeFriend').mockRejectedValue(new BitsApiError('Not in your circle', 404));
    const { onRemoved } = open();
    removeByTyping();
    await waitFor(() => expect(onRemoved).toHaveBeenCalledWith('ben'));
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith('ben');
  });

  it('changes nothing and says so when the connection fails', async () => {
    vi.spyOn(bitsApi, 'removeFriend').mockRejectedValue(new TypeError('Failed to fetch'));
    const { onRemoved, onClose } = open();
    removeByTyping();
    expect(await screen.findByRole('alert')).toHaveTextContent('No connection');
    expect(onRemoved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('OpenInvitesSheet', () => {
  // The server gives every link the same label, so the day is what tells them apart
  const invite = (code: string, day: string, uses: number, waiting = 0) => ({
    code,
    label: 'Connected in person via NFC',
    url: `https://bits.example/connect/${code}`,
    path: `/connect/${code}`,
    uses,
    maxUses: 25,
    waiting,
    createdAt: new Date(`${day} 2026 12:00`).getTime(),
    expiresAt: Date.now() + 5 * 24 * 3600_000,
  });
  const open = async (...invites: ReturnType<typeof invite>[]) => {
    vi.spyOn(bitsApi, 'getOpenInvites').mockResolvedValue({ invites });
    render(<OpenInvitesSheet onClose={vi.fn()} />);
    await waitFor(() => expect(screen.queryByText('Loading')).toBeNull());
  };

  it('lists open invites with what is left of them', async () => {
    await open(invite('a', 'March 2', 0), invite('b', 'March 9', 3));
    expect(screen.getByText('Made March 2')).toBeInTheDocument();
    expect(screen.queryByText(/NFC/)).toBeNull(); // nobody used this one, in person or otherwise
    expect(screen.getByText('Not used yet · ends in 5 days')).toBeInTheDocument();
    expect(screen.getByText('Used by 3 people · ends in 5 days')).toBeInTheDocument();
  });

  it('says how many people wait to join with an invite, and never that nobody used it', async () => {
    await open(invite('a', 'March 2', 0, 1), invite('b', 'March 9', 0, 4), invite('c', 'March 12', 3, 2));
    expect(screen.getByText('1 person waiting to join · ends in 5 days')).toBeInTheDocument();
    expect(screen.getByText('4 people waiting to join · ends in 5 days')).toBeInTheDocument();
    expect(screen.getByText('Used by 3 people, 2 waiting to join · ends in 5 days')).toBeInTheDocument();
    expect(screen.queryByText(/Not used yet/)).toBeNull();
  });

  it.each([
    ['Cancel the invite made March 2', 'The link stops working. 1 person is waiting to join with it and loses their place.'],
    ['Cancel the invite made March 9', 'The link stops working. 4 people are waiting to join with it and lose their place.'],
    ['Cancel all', 'The links stop working. 5 people are waiting to join with them and lose their place.'],
  ])('says that people who wait lose their place, before anything is cancelled: %s', async (button, words) => {
    const one = vi.spyOn(bitsApi, 'cancelInvite');
    const all = vi.spyOn(bitsApi, 'cancelAllInvites');
    await open(invite('a', 'March 2', 0, 1), invite('b', 'March 9', 2, 4));
    tap(button);
    expect(screen.getByRole('alertdialog')).toHaveTextContent(words);
    tap('Keep');
    expect(one).not.toHaveBeenCalled();
    expect(all).not.toHaveBeenCalled();
  });

  it('cancels one after asking, and removes only that one', async () => {
    const cancel = vi.spyOn(bitsApi, 'cancelInvite').mockResolvedValue({ ok: true });
    await open(invite('a', 'March 2', 0), invite('b', 'March 9', 3));
    tap('Cancel the invite made March 2');
    expect(screen.getByRole('alertdialog', { name: 'Cancel this invite?' })).toHaveTextContent(
      'The link stops working. People who already used it stay your friends.'
    );
    tap('Cancel invite');
    await waitFor(() => expect(screen.queryByText('Made March 2')).toBeNull());
    expect(cancel).toHaveBeenCalledWith('a');
    expect(screen.getByText('Made March 9')).toBeInTheDocument();
  });

  it('cancels all at once', async () => {
    const all = vi.spyOn(bitsApi, 'cancelAllInvites').mockResolvedValue({ ok: true, cancelled: 2 });
    await open(invite('a', 'March 2', 0), invite('b', 'March 9', 3));
    tap('Cancel all');
    tap('Cancel 2 invites');
    expect(await screen.findByText('No open invites')).toBeInTheDocument();
    expect(all).toHaveBeenCalledTimes(1);
  });

  it('explains itself when the list cannot be loaded, with a way to try again', async () => {
    const get = vi.spyOn(bitsApi, 'getOpenInvites').mockRejectedValueOnce(new TypeError('Failed to fetch'));
    render(<OpenInvitesSheet onClose={vi.fn()} />);
    expect(await screen.findByText(/^No connection/)).toBeInTheDocument();
    expect(screen.queryByText('No open invites')).toBeNull();
    get.mockResolvedValue({ invites: [] });
    tap('Try again');
    expect(await screen.findByText('No open invites')).toBeInTheDocument();
  });
});

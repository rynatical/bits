// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bitsApi, BitsApiError } from '../../src/api/client.ts';
import { CommentsSheet } from '../../src/components/CommentsSheet.tsx';
import { Friend, Reply } from '../../src/types.ts';
import { clearDrafts } from '../../src/utils/drafts.ts';
import { installFakeMicrophone } from './fakeMedia.ts';
import { testOutbox } from './outbox.ts';

const person = (id: string, name: string): Friend => ({
  id, handle: id, name, firstName: name.split(' ')[0], initials: name.slice(0, 2), bio: '', avatarGradient: '#333',
  metViaNfcDate: '', mutualFriendIds: [], isYou: id === 'me',
});
const people = { me: person('me', 'Sam'), maya: person('maya', 'Maya'), ben: person('ben', 'Benjamin-Alexander-the-Third') };
const comment = (id: string, over: Partial<Reply> = {}): Reply => ({
  id, authorId: 'maya', type: 'text', text: `Words of ${id}`, timestamp: '5m ago', threadId: id, ...over,
});
const GIF = { provider: 'giphy', id: 'g', mp4Url: 'https://media.giphy.com/g.mp4', width: 200, height: 120, title: 'A wave' } as const;
const inThread = (top: string, answered: string, authorId: string): Partial<Reply> => ({
  threadId: top, replyTo: { kind: 'visible', commentId: answered, authorId },
});

type Props = React.ComponentProps<typeof CommentsSheet>;
/** `add` is what the server does with a comment. It knows the same comments as the sheet. */
function open(replies: Reply[], { add = vi.fn(), ...over }: Partial<Props> & { add?: ReturnType<typeof vi.fn> } = {}) {
  let onServer = replies;
  vi.spyOn(bitsApi, 'getComments').mockImplementation(async () => ({ comments: onServer }));
  const props: Props = {
    postId: 'p1', authorFirstName: 'Maya', replies, friendsMap: people, currentUserId: 'me', onClose: vi.fn(),
    outbox: testOutbox(add), onSelectFriend: vi.fn(), onDeleted: vi.fn(), onShowToast: vi.fn(), ...over,
  };
  const view = render(<CommentsSheet {...props} />);
  const change = (next: Partial<Props>) => {
    onServer = next.replies ?? replies;
    view.rerender(<CommentsSheet {...props} {...next} />);
  };
  return { props, add, change };
}
const row = (id: string) => document.querySelector<HTMLElement>(`[data-row="${id}"]`)!;
const list = () => screen.getByTestId('comment-list');
const box = () => screen.getByPlaceholderText(/Add a comment|Reply to/i);
const tap = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

beforeAll(() => void (MotionGlobalConfig.skipAnimations = true));
afterAll(() => void (MotionGlobalConfig.skipAnimations = false));
beforeEach(() => {
  Element.prototype.scrollTo = vi.fn() as never;
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  clearDrafts();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('one comment', () => {
  const kinds: [string, Partial<Reply>, () => HTMLElement][] = [
    ['text', {}, () => screen.getByText('Words of c1')],
    ['a GIF', { type: 'gif', text: undefined, gif: GIF }, () => screen.getByLabelText('A wave')],
    ['a recording', { type: 'audio', text: undefined, audioUrl: '/media/a.m4a', audioDurationSec: 3 },
      () => screen.getByRole('button', { name: 'Play voice recording' })],
    ['a lost recording', { type: 'audio', text: undefined }, () => screen.getByText('This recording is not available.')],
  ];
  const labels: [string, Reply['replyTo'], string | null][] = [
    ['nobody', undefined, null],
    ['a friend', { kind: 'visible', commentId: 'x', authorId: 'ben' }, 'replying to Benjamin-Alexander-the-Third'],
    ['someone', { kind: 'hidden' }, 'replying to someone'],
    ['a deleted comment', { kind: 'deleted' }, 'replying to a deleted comment'],
  ];
  const all = kinds.flatMap((k) => labels.flatMap((l) => ['maya', 'me'].map((by) => [k[0], l[0], by, k, l] as const)));

  it.each(all)('%s, answering %s, by %s: every part in its place', (_kind, _label, by, [, over, content], [, replyTo, label]) => {
    open([comment('c1', { ...over, authorId: by, replyTo })]);
    const inRow = within(row('c1'));
    const name = by === 'me' ? 'You' : 'Maya';
    const parts = [
      inRow.getByRole('button', { name: by === 'me' ? 'View Sam' : 'View Maya' }),
      inRow.getByRole('button', { name }),
      inRow.getByText('5m ago'),
      ...(label ? [inRow.getByText((_, el) => el?.textContent === label && el.matches('button, span:not(button span)'))] : []),
      content(),
      inRow.getByRole('button', { name: 'Reply' }),
    ];
    for (let i = 1; i < parts.length; i++) {
      expect(parts[i - 1].compareDocumentPosition(parts[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    if (!label) expect(inRow.queryByText(/replying to/)).toBeNull();

    // The same room between the parts for every kind, and the menu's place is there even without a menu
    expect(inRow.getByTestId('comment-content').className).toBe('mt-1 flex');
    expect(inRow.getByTestId('comment-menu-place').className).toContain('w-8');
    expect(inRow.queryAllByRole('button', { name: 'Comment options' })).toHaveLength(by === 'me' ? 1 : 0);
  });

  it('looks the same one step further in, with a smaller picture', () => {
    open([comment('c1'), comment('c2', inThread('c1', 'c1', 'maya'))]);
    const classesOf = (id: string, name: string) =>
      within(row(id)).getByRole('button', { name }).className + screen.getByText(`Words of ${id}`).className;
    expect(classesOf('c2', 'Maya')).toBe(classesOf('c1', 'Maya'));
    expect(within(row('c1')).getByRole('button', { name: 'View Maya' }).firstElementChild!.className).toContain('w-8');
    expect(within(row('c2')).getByRole('button', { name: 'View Maya' }).firstElementChild!.className).toContain('w-6');
  });

  /** The parts of a comment that lead to a profile */
  const mentions = () =>
    [...screen.getByTestId('comment-content').querySelectorAll('button')].map((el) => el.textContent);

  it.each([
    ['@ben', ['@ben']],
    ['Ask @ben, @maya and (@Ben)!', ['@ben', '@maya', '@Ben']],
    ["It was @ben. And @maya's idea", ['@ben', '@maya']],
    ['first line\n@ben', ['@ben']],
    ['@benjamin and @ben_ are others', []],
    ['@bené is another word, and so is é@ben', []],
    ['Write to jane@ben.example or jane.doe@ben', []],
    ['https://video.example/@ben and http://x.example/?by=@ben', []],
    ['www.video.example/@ben or video.example/@ben', []],
    ['@nobody', []],
  ])('"%s" leads to the people it names, and only to them', (text, named) => {
    open([comment('c1', { text })]);
    expect(mentions()).toEqual(named);
    expect(screen.getByTestId('comment-content').textContent).toBe(text);
  });

  it('opens the profile of a person it names', () => {
    const { props } = open([comment('c1', { text: 'Hi @Ben' })]);
    tap('@Ben');
    expect(props.onSelectFriend).toHaveBeenCalledWith('ben');
  });

  it('keeps room for a GIF before it has loaded', () => {
    open([comment('c1', { type: 'gif', gif: GIF })]);
    expect(screen.getByLabelText('A wave').closest<HTMLElement>('[style*="aspect-ratio"]')?.style.aspectRatio).toBe('200 / 120');
  });
});

describe('conversations', () => {
  it('leads from an answer to what was answered, and marks it for a moment', async () => {
    open([comment('c1'), comment('c2', { ...inThread('c1', 'c1', 'maya'), authorId: 'ben' })]);
    tap('replying to Maya');
    await waitFor(() => expect(row('c1').dataset.lit).toBe('true'));
    expect(row('c2').dataset.lit).toBeUndefined();
    await waitFor(() => expect(row('c1').dataset.lit).toBeUndefined(), { timeout: 4000 });
  });

  it('does not fold away what somebody is reading when a third answer comes in', () => {
    const thread = ['r1', 'r2', 'r3'].map((id) => comment(id, inThread('c1', 'c1', 'maya')));
    const { change } = open([comment('c1'), ...thread.slice(0, 2)]);
    expect(screen.getByText('Words of r2')).toBeInTheDocument();
    change({ replies: [comment('c1'), ...thread] });
    expect(screen.getByText('Words of r2')).toBeInTheDocument();
    expect(screen.getByText('Words of r3')).toBeInTheDocument();
  });

  it('close the gap of "Hide replies" together with that of the answer that goes, not after it', async () => {
    const thread = ['r1', 'r2', 'r3'].map((id) => comment(id, inThread('c1', 'c1', 'maya')));
    const { change } = open([comment('c1'), ...thread]);
    tap('View 3 replies');
    MotionGlobalConfig.skipAnimations = false;
    const going = [row('r3'), screen.getByRole('button', { name: 'Hide replies' }).parentElement!.parentElement!];
    change({ replies: [comment('c1'), ...thread.slice(0, 2)] });
    await waitFor(() => expect(going.map((el) => el.style.height)).toEqual(['0px', '0px']));
    MotionGlobalConfig.skipAnimations = true;
  });

  describe('whose first comment is deleted', () => {
    /** The server calls the conversation something else then, because nobody can see its first comment any more. */
    const left = (id: string) => comment(id, { threadId: 'thread_0123456789ab', replyTo: { kind: 'deleted' } });
    const answers = ['r1', 'r2', 'r3', 'r4'];
    const all = [comment('c1'), ...answers.map((id) => comment(id, inThread('c1', 'c1', 'maya'))), comment('c9')];
    const shown = () => [...document.querySelectorAll<HTMLElement>('[data-row]')].map((el) => el.dataset.row);

    it('stay unfolded for somebody who reads them', async () => {
      const { change } = open(all);
      tap('View 4 replies');
      change({ replies: [...answers.map(left), comment('c9')] });
      await waitFor(() => expect(shown()).toEqual([...answers, 'c9']));
      expect(screen.getByRole('button', { name: 'Hide replies' })).toBeInTheDocument();
    });

    it('stay folded when they were', async () => {
      const { change } = open(all);
      change({ replies: [...answers.map(left), comment('c9')] });
      await waitFor(() => expect(shown()).toEqual(['r1', 'c9']));
      expect(screen.getByRole('button', { name: 'View 3 replies' })).toBeInTheDocument();
    });

    it('unfold when you answer in them, as any other', async () => {
      const { change, add } = open([...answers.map(left), comment('c9')]);
      fireEvent.click(within(row('r1')).getByRole('button', { name: 'Reply' }));
      fireEvent.change(box(), { target: { value: 'Me too' } });
      tap('Post comment');
      await waitFor(() => expect(add).toHaveBeenCalled());
      change({ replies: [...answers.map(left), comment('c9'), { ...left('mine'), authorId: 'me' }] });
      await waitFor(() => expect(shown()).toEqual([...answers, 'mine', 'c9']));
    });
  });

  it('keeps answers to somebody outside the circle together, the first of them on top', () => {
    open([
      comment('h1', { threadId: 'hidden', replyTo: { kind: 'hidden' } }),
      comment('c1'),
      comment('h2', { threadId: 'hidden', authorId: 'ben', replyTo: { kind: 'visible', commentId: 'h1', authorId: 'maya' } }),
    ]);
    expect([...document.querySelectorAll<HTMLElement>('[data-row]')].map((el) => el.dataset.row)).toEqual(['h1', 'h2', 'c1']);
    expect(screen.queryByRole('button', { name: 'replying to someone' })).toBeNull();
  });

  it('sends which comment is being answered, and says so above the field', async () => {
    const { add } = open([comment('c1'), comment('c2', { ...inThread('c1', 'c1', 'maya'), authorId: 'ben', replyToCommentId: 'c1' })]);
    fireEvent.click(within(row('c2')).getByRole('button', { name: 'Reply' }));
    expect(screen.getByText('Replying to')).toBeInTheDocument();
    expect(box()).toHaveValue(''); // the microphone stays at hand
    fireEvent.change(box(), { target: { value: 'Agreed' } });
    tap('Post comment');
    await waitFor(() =>
      expect(add).toHaveBeenCalledWith(expect.objectContaining({ replyToCommentId: 'c2', text: 'Agreed' }))
    );
  });
});

describe('a comment opened from a notification', () => {
  const answers = ['r1', 'r2', 'r3', 'r4'].map((id) => comment(id, inThread('c1', 'c1', 'maya')));

  it('is unfolded, scrolled to and marked once the comments are there', async () => {
    const { change } = open([], { loading: true, showCommentId: 'r3' });
    expect(Element.prototype.scrollTo).not.toHaveBeenCalled();
    change({ loading: false, showCommentId: 'r3', replies: [comment('c1'), ...answers] });
    await waitFor(() => expect(row('r3').dataset.lit).toBe('true'));
    expect(Element.prototype.scrollTo).toHaveBeenCalled();
  });

  it('says so when it is gone, without saying whose it was', async () => {
    const { props } = open([comment('c1')], { showCommentId: 'gone' });
    await waitFor(() => expect(props.onShowToast).toHaveBeenCalledWith("This comment isn't available any more."));
  });
});

describe('the place in the list', () => {
  beforeEach(() => {
    // Every row is 60 high
    const place = (el: Element) => [...document.querySelectorAll('[data-row]')].indexOf(el) * 60;
    vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
      return this.dataset.row ? place(this) : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(60);
  });
  const ten = Array.from({ length: 10 }, (_, i) => comment(`c${i}`));

  it('stays when an answer comes in further up', () => {
    const { change } = open(ten);
    list().scrollTop = 250;
    fireEvent.scroll(list());
    change({ replies: [...ten, comment('late', inThread('c1', 'c1', 'maya'))] });
    expect(list().scrollTop).toBe(310);
  });

  it('does not jump when a comment above is deleted or a conversation above is folded with queued scroll events', () => {
    const thread = [
      comment('c0'),
      comment('r1', inThread('c0', 'c0', 'maya')),
      comment('r2', inThread('c0', 'c0', 'maya')),
      comment('r3', inThread('c0', 'c0', 'maya')),
    ];
    const rest = Array.from({ length: 8 }, (_, i) => comment(`c${i + 1}`));
    const { change } = open([...thread, ...rest]);
    tap('View 3 replies');
    // Scrolled down to c3 (index 6 -> offsetTop 360), visual top = 360 - 370 = -10
    list().scrollTop = 370;
    fireEvent.scroll(list());
    expect(row('c3').offsetTop - list().scrollTop).toBe(-10);

    // Delete c1 (index 4 -> above c3); list adjusts scrollTop 370 -> 310
    change({ replies: [...thread, ...rest.filter((c) => c.id !== 'c1')] });
    expect(row('c3').offsetTop - list().scrollTop).toBe(-10);

    // Now fold c0's 3 replies while queued scroll event fires at scrollTop 310
    fireEvent.scroll(list());
    tap('Hide replies');
    expect(row('c3').offsetTop - list().scrollTop).toBe(-10);
  });

  it('stays when something comes in further down, and at the very top', () => {
    const { change } = open(ten);
    change({ replies: [...ten, comment('late')] });
    expect(list().scrollTop).toBe(0);
    list().scrollTop = 250;
    fireEvent.scroll(list());
    change({ replies: [...ten, comment('late'), comment('later')] });
    expect(list().scrollTop).toBe(250);
  });

  it('goes to your own comment once it is posted, and not to one of a friend', async () => {
    const { change, add } = open(ten);
    change({ replies: [...ten, comment('theirs')] });
    expect(Element.prototype.scrollTo).not.toHaveBeenCalled();
    fireEvent.change(box(), { target: { value: 'Mine' } });
    tap('Post comment');
    await waitFor(() => expect(add).toHaveBeenCalled());
    change({ replies: [...ten, comment('theirs'), comment('mine', { authorId: 'me' })] });
    await waitFor(() => expect(Element.prototype.scrollTo).toHaveBeenCalledTimes(1));
  });
});

describe('writing a comment', () => {
  /** What is in the row at the bottom, from left to right. */
  const composer = () =>
    [...screen.getByTestId('composer-row').querySelectorAll('button, textarea')].map(
      (el) => el.getAttribute('aria-label') ?? el.tagName.toLowerCase()
    );

  it('keeps the same three places while typing and answering', () => {
    vi.stubEnv('VITE_GIPHY_API_KEY', 'test-key');
    open([comment('c1')]);
    expect(composer()).toEqual(['Open GIF keyboard', 'textarea', 'Record voice comment']);
    fireEvent.click(within(row('c1')).getByRole('button', { name: 'Reply' }));
    expect(composer()).toEqual(['Open GIF keyboard', 'textarea', 'Record voice comment']);
    expect(screen.getByTestId('composer-row')).not.toHaveTextContent('Replying');
    fireEvent.change(box(), { target: { value: 'Hi' } });
    expect(composer()).toEqual(['Open GIF keyboard', 'textarea', 'Post comment']);
  });

  it('sends with Enter, and starts a new line with Shift and Enter', async () => {
    const { add } = open([]);
    fireEvent.change(box(), { target: { value: 'Two\nlines' } });
    expect(box()).toHaveValue('Two\nlines');
    expect(fireEvent.keyDown(box(), { key: 'Enter', shiftKey: true })).toBe(true); // the field does it itself
    expect(add).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(box(), { key: 'Enter' })).toBe(false); // sent, so no new line as well
    await waitFor(() => expect(add).toHaveBeenCalledWith(expect.objectContaining({ text: 'Two\nlines' })));
    expect(add).toHaveBeenCalledTimes(1);
    expect(box()).toHaveAttribute('enterkeyhint', 'send');
  });

  it('does not send while a word is still being put together on the keyboard', () => {
    const { add } = open([]);
    fireEvent.change(box(), { target: { value: 'にほん' } });
    fireEvent.keyDown(box(), { key: 'Enter', isComposing: true });
    fireEvent.keyDown(box(), { key: 'Enter', keyCode: 229 }); // how Safari says the same
    expect(add).not.toHaveBeenCalled();
  });

  it('names somebody at the start of a new line without losing that line', () => {
    open([]);
    fireEvent.change(box(), { target: { value: 'Hello\n@be' } });
    tap(/@ben/);
    expect(box()).toHaveValue('Hello\n@ben ');
  });

  it('shows the lines of a comment as they were written', () => {
    open([comment('c1', { text: 'One\nTwo' })]);
    expect(screen.getByText(/One/)).toHaveClass('whitespace-pre-line');
  });

  it('keeps them while recording and with a recording that could not be sent', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:http://localhost/voice');
    URL.revokeObjectURL = vi.fn();
    const mic = installFakeMicrophone();
    const { add } = open([], { add: vi.fn().mockRejectedValueOnce(new BitsApiError('The server is busy.', 429)) });
    tap('Record voice comment');
    const sendIt = await screen.findByRole('button', { name: 'Send voice comment' });
    await act(async () => mic.advance(4000));
    expect(composer()).toEqual(['textarea', 'Record voice comment']);
    expect(screen.getByRole('button', { name: 'Record voice comment' })).toBeDisabled();
    await waitFor(() => expect(screen.getByText(/Recording/)).toHaveTextContent('Recording 0:04'));

    fireEvent.click(sendIt);
    expect(await screen.findByText('The server is busy.')).toBeInTheDocument();
    expect(composer()).toEqual(['textarea', 'Record voice comment']);
    expect(within(screen.getByTestId('composer-row')).queryByRole('button', { name: 'Play voice recording' })).toBeNull();
    tap('Try again');
    await waitFor(() => expect(screen.queryByText('The server is busy.')).toBeNull());
    const [first, second] = add.mock.calls.map(([sent]) => sent.clientId);
    expect(second).toBe(first); // so it can never be there twice
    mic.restore();
  });

  it('keeps the words, says what went wrong and tries again', async () => {
    const { add } = open([], { add: vi.fn().mockRejectedValueOnce(new BitsApiError('The server is busy.', 429)) });
    fireEvent.change(box(), { target: { value: 'Hello' } });
    tap('Post comment');
    expect(await screen.findByText('The server is busy.')).toBeInTheDocument();
    expect(box()).toHaveValue('Hello');
    tap('Try again');
    await waitFor(() => expect(box()).toHaveValue(''));
    expect(add).toHaveBeenCalledTimes(2);
  });
});

describe('the list itself', () => {
  it('takes only what was sent out of the field, not what was typed meanwhile', async () => {
    let arrived = () => {};
    const add = vi.fn(() => new Promise<boolean>((done) => (arrived = () => done(true))));
    open([comment('c1'), comment('c2', { authorId: 'ben' })], { add });
    const type = (value: string) => fireEvent.change(box(), { target: { value } });

    type('See you at 8');
    tap('Post comment');
    type('See you at 8, and bring a jacket');
    await act(async () => arrived());
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ text: 'See you at 8' }));
    expect(box()).toHaveValue(', and bring a jacket');

    type('Yes');
    tap('Post comment');
    type('Something else entirely');
    await act(async () => arrived());
    expect(box()).toHaveValue('Something else entirely');
  });

  it('keeps the comment you chose to answer while the one before is still being sent', async () => {
    let arrived = () => {};
    const add = vi.fn(() => new Promise<boolean>((done) => (arrived = () => done(true))));
    open([comment('c1'), comment('c2', { authorId: 'ben' })], { add });
    fireEvent.click(within(row('c1')).getByRole('button', { name: 'Reply' }));
    fireEvent.change(box(), { target: { value: 'Yes' } });
    tap('Post comment');
    fireEvent.click(within(row('c2')).getByRole('button', { name: 'Reply' }));
    await waitFor(() => expect(add).toHaveBeenCalled());
    await act(async () => arrived());
    expect(box()).toHaveValue('');
    expect(box()).toHaveAttribute('placeholder', 'Reply to Benjamin-Alexander-the-Third…');
  });

  it('never cuts anything off: it says how much still fits, and waits while it is too long', () => {
    const { add } = open([]);
    const type = (length: number) => fireEvent.change(box(), { target: { value: 'a'.repeat(length) } });
    type(400);
    expect(screen.queryByText(/character/)).toBeNull();
    type(590);
    expect(screen.getByText('10 characters left')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Post comment' })).toBeEnabled();
    type(601);
    expect(screen.getByText('1 character too many')).toBeInTheDocument();
    expect(box()).toHaveValue('a'.repeat(601));
    tap('Post comment');
    fireEvent.submit(screen.getByTestId('composer-row'));
    expect(add).not.toHaveBeenCalled();
  });

  it('lets you delete your own comment, after a question', async () => {
    const remove = vi.spyOn(bitsApi, 'deleteComment').mockResolvedValue({ commentCount: 1 } as never);
    const { props } = open([comment('c1'), comment('c2', { authorId: 'me' })]);
    tap('Comment options');
    tap('Delete comment');
    expect(remove).not.toHaveBeenCalled();
    tap('Delete');
    await waitFor(() => expect(props.onDeleted).toHaveBeenCalledWith('c2', 1));
    expect(remove).toHaveBeenCalledWith('p1', 'c2');
  });

  it('can be loaded again, and stays on screen while that happens', () => {
    const refresh = { phase: 'refreshing' as const, message: 'Refreshing', refresh: vi.fn() };
    open([comment('c1')], { refresh });
    tap('Comments, refresh');
    expect(refresh.refresh).toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('Refreshing');
    expect(screen.getByText('Words of c1')).toBeInTheDocument();
  });

  it('says so without hiding or moving anything, when only the newest are missing', () => {
    const { props } = open([comment('c1')], { loadError: 'No connection.', onRetryLoad: vi.fn() });
    expect(row('c1')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('These may not be all comments. No connection.');
    expect(list()).not.toContainElement(screen.getByRole('alert')); // it lies over the list, not in it
    tap('Try again');
    expect(props.onRetryLoad).toHaveBeenCalled();
  });

  it('does not count what it does not know yet', () => {
    const { change } = open([], { loading: true });
    expect(screen.queryByText('0')).toBeNull();
    change({ loading: false, loadError: 'No connection.' });
    expect(screen.queryByText('0')).toBeNull();
    change({ loading: false });
    expect(screen.getByText('0')).toBeInTheDocument();
  });

  it('says what went wrong when it could not be loaded, and tries again', () => {
    const onRetryLoad = vi.fn();
    open([], { loadError: 'No connection. Check your internet and try again.', onRetryLoad });
    expect(screen.queryByText('No comments yet')).toBeNull();
    expect(screen.getByText(/^No connection/)).toBeInTheDocument();
    tap('Try again');
    expect(onRetryLoad).toHaveBeenCalled();
  });
});

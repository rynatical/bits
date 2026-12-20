// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bitsApi } from '../../src/api/client.ts';
import { App } from '../../src/App.tsx';
import { after, deleteComment, happens, installServer, lost, person, server, talk, wait } from './appServer.ts';
import { installFakeMicrophone } from './fakeMedia.ts';

/** From the first letter or the first second of sound to the comment in the list, or to a clear word about it. */
let mic: ReturnType<typeof installFakeMicrophone>;
let upload: ReturnType<typeof vi.spyOn>;
let reload: ReturnType<typeof vi.fn>;

beforeAll(() => {
  vi.useFakeTimers();
  MotionGlobalConfig.skipAnimations = true;
});
afterAll(() => {
  vi.useRealTimers();
  MotionGlobalConfig.skipAnimations = false;
});
beforeEach(() => {
  window.localStorage.clear();
  mic = installFakeMicrophone();
  installServer();
  server.posts = [talk('p3', 'Newest thought'), talk('p2', 'Second thought')];
  const app = globalThis.fetch;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) =>
    String(url).startsWith('blob:') ? { blob: async () => new Blob(['my voice'], { type: 'audio/mp4' }) } : app(url, init)
  );
  let recordings = 0;
  URL.createObjectURL = vi.fn(() => `blob:http://localhost/voice-${++recordings}`);
  URL.revokeObjectURL = vi.fn();
  upload = vi.spyOn(bitsApi, 'uploadMedia').mockImplementation(
    async (media) => ({ mediaKey: `key-${media.kind}`, mediaUrl: `/media/${media.kind}` }) as never
  );
  for (const method of ['play', 'pause', 'load'] as const) {
    vi.spyOn(HTMLMediaElement.prototype, method).mockImplementation((async () => {}) as never);
  }
  reload = vi.fn();
  vi.stubGlobal('location', { ...window.location, reload } as never);
});
afterEach(() => {
  cleanup();
  mic.restore();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const start = async () => {
  const app = render(<App />);
  await wait(3000);
  return app;
};
const button = (name: string | RegExp) => screen.queryAllByRole('button', { name }).at(-1);
const tap = async (name: string | RegExp, within_?: HTMLElement) => {
  const all = within_ ? within(within_).getAllByRole('button', { name }) : screen.getAllByRole('button', { name });
  fireEvent.click(all.at(-1)!);
  await wait(400);
};
/** The comments of the post in view */
const openComments = async () => {
  fireEvent.click(screen.getAllByRole('button', { name: /^(Comments|\d+ comments?)$/ })[0]);
  await wait(400);
};
const box = () => screen.getByPlaceholderText(/Add a comment|Reply to/) as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const sheet = () => screen.queryByRole('dialog', { name: 'Comments' });
const row = (id: string) => document.querySelector<HTMLElement>(`[data-row="${id}"]`)!;

const COMMENTS = '/api/posts/p3/comments';
const posted = () => server.calls.filter((c) => c === `POST ${COMMENTS}`).length;
const onServer = () => (server.comments.p3 ?? []).filter((c) => c.authorId === 'sam');
const record = async (seconds = 4) => {
  await tap('Record voice comment');
  mic.advance(seconds * 1000);
  await wait(200);
};
/** FileReader reads the recording in real time, which the test's own clock knows nothing about. */
const until = (check: () => void) =>
  vi.waitFor(async () => {
    await wait(50);
    check();
  });
/** Breaks the way of one kind of request, or of its answer, until told otherwise. */
const breakLine = (which: string, part: 'there' | 'back') =>
  (server.onTheWay = (call) => (call.startsWith(which) ? { [part]: lost() } : undefined));
const noConnection = () => (server.onTheWay = () => ({ there: lost() }));
const connectionIsBack = () => (server.onTheWay = null);

describe('a voice comment', () => {
  beforeEach(async () => {
    await start();
    await openComments();
  });

  it('can be thrown away while it is being recorded', async () => {
    await record();
    expect(screen.getByText(/Recording/)).toHaveTextContent('Recording 0:04');
    await tap('Discard voice comment');
    expect(mic.stopped).toBe(true);
    expect(screen.queryByText(/Recording/)).toBeNull();
    expect(button('Send voice comment')).toBeUndefined();
    expect(upload).not.toHaveBeenCalled();
    expect(posted()).toBe(0);
    expect(button('Record voice comment')).toBeEnabled();
  });

  it('is never sent by the time limit alone: it waits under the same two buttons', async () => {
    await record(61);
    expect(screen.queryByText(/Recording/)).toBeNull();
    expect(button('Play voice recording')).toBeInTheDocument();
    expect(upload).not.toHaveBeenCalled();
    await tap('Send voice comment');
    await until(() => expect(onServer()).toHaveLength(1));
    expect(onServer()[0]).toMatchObject({ type: 'audio', audioDurationSec: 60 });
    expect(button('Send voice comment')).toBeUndefined();
  });

  it.each([
    ['a call takes the microphone', () => mic.mute()],
    ['the headset is taken off', () => mic.end()],
    ['the recorder gives up', () => mic.breakOff()],
  ])('keeps what was said when %s, says why it stopped, and is only sent when you say so', async (_what, happens) => {
    await record();
    await act(async () => happens());
    await wait(600);
    expect(mic.isRecording()).toBe(false);
    expect(mic.stopped).toBe(true);
    expect(screen.queryByText(/^Recording/)).toBeNull();
    expect(button('Play voice recording')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('The microphone stopped, maybe because of a call. What you said until then is here.');
    expect(upload).not.toHaveBeenCalled();
    await wait(10_000);
    expect(screen.getByRole('alert')).toBeInTheDocument(); // still there when the call is over
    await tap('Send voice comment');
    await until(() => expect(onServer()).toHaveLength(1));
    expect(onServer()[0]).toMatchObject({ type: 'audio', audioDurationSec: 4 });
    expect(screen.queryByText(/The microphone stopped/)).toBeNull();
  });

  it('goes on when the phone mutes the microphone only for a moment', async () => {
    await record();
    await act(async () => mic.mute());
    await wait(300);
    await act(async () => mic.mute(false));
    await wait(1000);
    expect(mic.isRecording()).toBe(true);
    await tap('Discard voice comment');
  });

  it('says so when the microphone gives nothing from the start', async () => {
    cleanup();
    mic.restore();
    mic = installFakeMicrophone({ muted: true });
    installServer();
    await start();
    await openComments();
    await tap('Record voice comment');
    await wait(600);
    expect(mic.stopped).toBe(true);
    expect(screen.getByText('The microphone gave no sound. Check that no call or other app is using it, then try again.')).toBeInTheDocument();
    expect(button('Record voice comment')).toBeEnabled();
    expect(button('Send voice comment')).toBeUndefined();
  });

  it('is not uploaded any further once it is discarded', async () => {
    let stopped = false;
    upload.mockImplementation(
      (_media: unknown, onProgress: (f: number) => void, signal: AbortSignal) =>
        new Promise((_, reject) => {
          onProgress(0.4);
          signal.addEventListener('abort', () => {
            stopped = true;
            reject(new TypeError('stopped'));
          });
        })
    );
    await record();
    await tap('Send voice comment');
    await until(() => expect(screen.getByText('Sending 40%')).toBeInTheDocument());
    await tap('Discard voice comment');
    expect(stopped).toBe(true);
    expect(posted()).toBe(0);
    expect(button('Discard voice comment')).toBeUndefined();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('is deleted again when it was discarded after it had gone out', async () => {
    server.onTheWay = (call) => (call === `POST ${COMMENTS}` ? { back: after(3000) } : undefined);
    await record();
    await tap('Send voice comment');
    await until(() => expect(onServer()).toHaveLength(1));
    await tap('Discard voice comment');
    expect(button('Discard voice comment')).toBeInTheDocument(); // not yet: nobody can know
    await wait(4000);
    expect(onServer()).toHaveLength(0);
    expect(button('Discard voice comment')).toBeUndefined();
    expect(within(sheet()!).queryByRole('button', { name: 'Play voice recording' })).toBeNull();
  });

  it('is also found and deleted when the answer about it got lost', async () => {
    server.onTheWay = (call) =>
      call.startsWith('POST /api/posts') ? { back: after(2000).then(lost) } : undefined;
    await record();
    await tap('Send voice comment');
    await until(() => expect(onServer()).toHaveLength(1));
    await tap('Discard voice comment');
    await wait(6000);
    expect(onServer()).toHaveLength(0);
    expect(button('Discard voice comment')).toBeUndefined();
  });

  it('only counts as discarded when that is certain', async () => {
    server.onTheWay = (call) => (call.startsWith('POST /api/posts') ? { back: after(1000).then(lost) } : undefined);
    await record();
    await tap('Send voice comment');
    await until(() => expect(onServer()).toHaveLength(1));
    noConnection();
    await tap('Discard voice comment');
    await wait(5000);
    expect(screen.getByRole('alert')).toHaveTextContent("No connection, so we couldn't check. Your voice comment may still be posted.");
    connectionIsBack();
    await tap('Try again');
    await wait(2000);
    expect(onServer()).toHaveLength(0);
    expect(button('Discard voice comment')).toBeUndefined();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('is not announced again and again when it cannot be taken back', async () => {
    server.onTheWay = (call) => (call.startsWith('POST /api/posts') ? { back: after(1000).then(lost) } : undefined);
    await record();
    await tap('Send voice comment');
    await until(() => expect(onServer()).toHaveLength(1));
    server.onTheWay = (call) => (call === `GET ${COMMENTS}` || call.startsWith('DELETE') ? { there: lost() } : undefined);
    await tap('Discard voice comment');
    await tap('Close comments');
    await wait(5000);
    expect(screen.getByText('Your voice comment may still be posted.')).toBeInTheDocument();
    await tap('Dismiss');
    await wait(20_000);
    expect(screen.queryByText('Your voice comment may still be posted.')).toBeNull();
    connectionIsBack();
    await wait(6000);
    expect(onServer()).toHaveLength(0); // done as soon as it could be
  });

  it('asks before the sheet closes over a running recording, and then nothing is posted', async () => {
    await record();
    await tap('Close comments');
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    await tap('Keep it');
    expect(screen.getByText(/Recording/)).toBeInTheDocument();
    await tap('Close comments');
    await tap('Discard');
    expect(sheet()).toBeNull();
    await wait(3000);
    expect(mic.stopped).toBe(true);
    expect(upload).not.toHaveBeenCalled();
    expect(posted()).toBe(0);
  });

  it('that is not sent yet can wait for later, or be thrown away', async () => {
    await record(61);
    await tap('Close comments');
    expect(screen.getByRole('alertdialog')).toHaveTextContent('bits keeps it until you close the app');
    await tap('Keep it for later');
    expect(sheet()).toBeNull();
    await openComments();
    expect(button('Send voice comment')).toBeInTheDocument();
    await tap('Close comments');
    await tap('Discard', screen.getByRole('alertdialog'));
    expect(sheet()).toBeNull();
    await openComments();
    expect(button('Send voice comment')).toBeUndefined();
    expect(posted()).toBe(0);
  });

  it('goes on being sent after the comments were closed', async () => {
    server.onTheWay = (call) => (call.startsWith('POST') ? { there: after(2000) } : undefined);
    await record();
    await tap('Send voice comment');
    await until(() => expect(posted()).toBe(1));
    await tap('Close comments');
    expect(sheet()).toBeNull(); // nothing to ask: nothing is lost
    await wait(2500);
    expect(onServer()).toHaveLength(1);
    expect(screen.getByText('Your voice comment is posted')).toBeInTheDocument();
  });

  it('that could not be sent is there again, from wherever you are', async () => {
    breakLine(`POST ${COMMENTS}`, 'there');
    await record();
    await tap('Send voice comment');
    await tap('Close comments');
    await until(() => expect(screen.getByText("Your voice comment wasn't posted.")).toBeInTheDocument());
    await tap('Profile');
    expect(screen.getByText("Your voice comment wasn't posted.")).toBeInTheDocument();
    connectionIsBack();
    await tap('Open');
    expect(within(sheet()!).getByRole('button', { name: 'Play voice recording' })).toBeInTheDocument();
    expect(screen.queryByText("Your voice comment wasn't posted.")).toBeNull();
    await tap('Try again');
    await until(() => expect(onServer()).toHaveLength(1));
    expect(upload).toHaveBeenCalledTimes(1); // the sound itself had arrived
  });
});

describe('words that were not posted', () => {
  it('say so over whatever is open, and Open leads back to them', async () => {
    await start();
    await openComments();
    type('See you at eight');
    server.onTheWay = (call) => (call === `POST ${COMMENTS}` ? { there: after(1500).then(lost) } : undefined);
    await tap('Post comment');
    await tap('Close comments');
    await tap('Profile');
    await tap('Preferences');
    expect(screen.queryByText("Your comment wasn't posted.")).toBeNull();
    await wait(4000);
    expect(screen.getByText("Your comment wasn't posted.")).toBeInTheDocument();
    const first = server.sent[COMMENTS];

    connectionIsBack();
    await tap('Open');
    expect(within(screen.getAllByTestId('pushed-screen')[0]).getByText('Newest thought')).toBeInTheDocument();
    expect(box()).toHaveValue('See you at eight');
    expect(screen.queryByText("Your comment wasn't posted.")).toBeNull();
    await tap('Try again');
    expect(server.sent[COMMENTS]).toEqual(first); // so the server can tell it is the same one
    expect(onServer()).toHaveLength(1);
    expect(box()).toHaveValue('');
  });

  it('need no message while they are in front of you, nor once you have put it away', async () => {
    await start();
    await openComments();
    type('Hello');
    breakLine(`POST ${COMMENTS}`, 'there');
    await tap('Post comment');
    await wait(3000);
    expect(screen.getByRole('alert')).toHaveTextContent('No connection. Check your internet and try again.');
    await tap('Close comments');
    expect(screen.queryByText("Your comment wasn't posted.")).toBeNull(); // they know

    await openComments();
    await tap('Try again');
    await tap('Close comments');
    await wait(3000);
    await tap('Dismiss');
    expect(screen.queryByText("Your comment wasn't posted.")).toBeNull();
    await openComments();
    expect(box()).toHaveValue('Hello');
  });

  it('are not called unposted while nobody knows', async () => {
    await start();
    await openComments();
    type('Hello');
    server.onTheWay = (call) => (call === `POST ${COMMENTS}` ? { back: after(500).then(lost) } : call.startsWith('GET') ? { there: after(600).then(lost) } : undefined);
    fireEvent.click(button('Post comment')!);
    await tap('Close comments');
    await wait(5000);
    expect(onServer()).toHaveLength(1); // it did arrive
    expect(screen.getByText('Your comment may not be posted.')).toBeInTheDocument();
    connectionIsBack();
    await wait(7000); // found out by itself
    expect(screen.queryByText(/may not be posted/)).toBeNull();
    await openComments();
    expect(box()).toHaveValue('');
    expect(screen.getAllByText('Hello')).toHaveLength(1);
  });

  it('are posted once when only the answer got lost', async () => {
    await start();
    await openComments();
    type('Hello');
    breakLine(`POST ${COMMENTS}`, 'back');
    await tap('Post comment');
    await wait(3000);
    expect(onServer()).toHaveLength(1);
    expect(box()).toHaveValue('');
    expect(screen.getAllByText('Hello')).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('are posted once when the live update is faster than the answer', async () => {
    await start();
    await openComments();
    type('Hello');
    server.onTheWay = (call) => (call === `POST ${COMMENTS}` ? { back: after(9000) } : undefined);
    await tap('Post comment');
    await wait(6000);
    expect(within(screen.getByTestId('comment-list')).getAllByText('Hello')).toHaveLength(1);
    await wait(6000);
    expect(within(screen.getByTestId('comment-list')).getAllByText('Hello')).toHaveLength(1);
    expect(box()).toHaveValue('');
    await tap('Close comments');
    expect(screen.getByRole('button', { name: '1 comment' })).toBeInTheDocument();
  });

  it('are forgotten when you empty the field yourself', async () => {
    await start();
    await openComments();
    type('Hello');
    breakLine(`POST ${COMMENTS}`, 'there');
    await tap('Post comment');
    await wait(3000);
    expect(button('Try again')).toBeInTheDocument();
    type('');
    expect(button('Try again')).toBeUndefined();
  });

  it('are not taken for an older comment that says the same', async () => {
    server.comments.p3 = [{ id: 'c1', authorId: 'sam', type: 'text', text: 'Yes' }];
    await start();
    server.onTheWay = (call) =>
      call === `GET ${COMMENTS}` ? { there: after(3000) } : call === `POST ${COMMENTS}` ? { there: lost() } : undefined;
    await openComments();
    type('Yes'); // before the list is there
    await tap('Post comment');
    await wait(12_000);
    expect(box()).toHaveValue('Yes');
    expect(button('Try again')).toBeInTheDocument();
  });

  it('say that the post is gone when its friend is', async () => {
    await start();
    await openComments();
    type('Hello');
    await tap('Close comments');
    server.circle = [];
    happens('circle.disconnected', { userA: 'kim', userB: 'sam' });
    await wait(6000);
    expect(screen.getByText("That post isn't available any more, so your comment wasn't posted.")).toBeInTheDocument();
    expect(JSON.stringify(window.localStorage)).not.toContain('Hello');
  });

  it('say that the post is gone, and offer no other try', async () => {
    await start();
    await openComments();
    type('Hello');
    server.posts = server.posts.filter((p) => p.id !== 'p3');
    await tap('Post comment');
    await wait(3000);
    expect(screen.getByText("That post isn't available any more, so your comment wasn't posted.")).toBeInTheDocument();
    expect(button('Try again')).toBeUndefined();
    expect(button('Open')).toBeUndefined();
    expect(sheet()).toBeNull();
    expect(screen.queryByText('Newest thought')).toBeNull();
  });
});

describe('an answer to a comment', () => {
  const said = (id: string, text: string) => ({ id, authorId: 'kim', type: 'text', text });
  const reply = () => fireEvent.click(within(row('c1')).getByRole('button', { name: 'Reply' }));
  beforeEach(async () => {
    server.comments.p3 = [said('c1', 'Who is coming?'), said('c2', 'Anyone?')];
    await start();
    await openComments();
    reply();
    type('Me');
  });

  it('asks whether it should stand on its own when that comment was just deleted', async () => {
    deleteComment('p3', 'c1');
    await tap('Post comment');
    expect(posted()).toBe(0);
    expect(screen.getByRole('alert')).toHaveTextContent("The comment you're replying to isn't there any more.");
    expect(box()).toHaveValue('Me');
    await tap('Post on its own');
    expect(onServer()).toMatchObject([{ text: 'Me', replyToCommentId: undefined }]);
    expect(screen.queryByText('Replying to')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says so when that happened in the very moment it was sent', async () => {
    server.onTheWay = (call) =>
      call === `POST ${COMMENTS}` ? { there: after(100).then(() => deleteComment('p3', 'c1')) } : undefined;
    await tap('Post comment');
    await wait(1000);
    expect(onServer()).toHaveLength(1);
    expect(screen.getByText('The comment you answered was just deleted, so yours stands on its own.')).toBeInTheDocument();
  });

  it('that was never begun is not still waiting the next time', async () => {
    type('');
    expect(screen.getByText('Replying to')).toBeInTheDocument();
    await tap('Close comments');
    await openComments();
    expect(screen.queryByText('Replying to')).toBeNull();
  });

  it('still knows whom it answers when the same comments open again', async () => {
    await tap('Close comments');
    await openComments();
    expect(box()).toHaveValue('Me');
    expect(screen.getByText('Replying to')).toBeInTheDocument();
    await tap('Post comment');
    expect(onServer()).toMatchObject([{ text: 'Me', replyToCommentId: 'c1' }]);
  });
});

describe('closing the app', () => {
  it('leaves the words, with whom they answer, at the post they belong to', async () => {
    server.comments.p3 = [{ id: 'c1', authorId: 'kim', type: 'text', text: 'Who is coming?' }];
    const app = await start();
    await openComments();
    fireEvent.click(within(row('c1')).getByRole('button', { name: 'Reply' }));
    type('Me');
    app.unmount();

    await start();
    expect(screen.queryByText(/wasn't posted/)).toBeNull(); // it was never sent
    await openComments();
    expect(box()).toHaveValue('Me');
    expect(screen.getByText('Replying to')).toBeInTheDocument();
    server.posts = [talk('p2', 'Second thought')]; // and nowhere else
    cleanup();
    await start();
    await openComments();
    expect(box()).toHaveValue('');
  });

  it('while a comment is being sent: the next start finds out that it arrived', async () => {
    const app = await start();
    await openComments();
    type('Hello');
    server.onTheWay = (call) => (call === `POST ${COMMENTS}` ? { back: new Promise(() => {}) } : undefined);
    await tap('Post comment');
    app.unmount();
    connectionIsBack();
    await start();
    await wait(6000);
    expect(screen.queryByText(/posted\./)).toBeNull();
    await openComments();
    expect(box()).toHaveValue('');
    expect(screen.getAllByText('Hello')).toHaveLength(1);
  });

  it('while a comment is being sent: the next start says that it did not arrive', async () => {
    const app = await start();
    await openComments();
    type('Hello');
    server.onTheWay = (call) => (call === `POST ${COMMENTS}` ? { there: new Promise(() => {}) } : undefined);
    await tap('Post comment');
    const first = server.sent[COMMENTS];
    app.unmount();
    connectionIsBack();
    await start();
    await wait(6000);
    expect(screen.getByText("Your comment wasn't posted.")).toBeInTheDocument();
    await tap('Open');
    expect(box()).toHaveValue('Hello');
    await tap('Try again');
    expect(server.sent[COMMENTS]).toEqual(first);
    expect(onServer()).toHaveLength(1);
  });

  it('while a recording is being sent: the next start says that it is gone', async () => {
    const app = await start();
    await openComments();
    await record();
    server.onTheWay = (call) => (call === `POST ${COMMENTS}` ? { there: new Promise(() => {}) } : undefined);
    await tap('Send voice comment');
    await until(() => expect(posted()).toBe(1));
    app.unmount();
    connectionIsBack();
    await start();
    await wait(6000);
    expect(screen.getByText("Your voice comment wasn't posted. bits only keeps a recording while it is open.")).toBeInTheDocument();
  });
});

describe('signing out', () => {
  const signOut = async () => {
    await tap('Profile');
    await tap('Preferences');
    await tap('Sign Out');
  };
  beforeEach(async () => {
    await start();
    await openComments();
    type('Only for Kim');
    await tap('Close comments');
  });

  it('asks first while there are words that are not posted, and then leaves nothing behind', async () => {
    await signOut();
    expect(screen.getByRole('alertdialog')).toHaveTextContent("1 comment isn't posted yet");
    expect(server.calls).not.toContain('POST /api/auth/logout');
    await tap('Sign out', screen.getByRole('alertdialog'));
    expect(server.calls).toContain('POST /api/auth/logout');
    expect(JSON.stringify(window.localStorage)).not.toContain('Only for Kim');
  });

  it('from another phone takes them along as well', async () => {
    server.signedIn = false;
    await wait(8000);
    expect(screen.getByPlaceholderText('yourname')).toBeInTheDocument();
    expect(JSON.stringify(window.localStorage)).not.toContain('Only for Kim');
  });

  it('while the app was closed does too, and nobody else ever sees them', async () => {
    cleanup();
    server.me = person('lea', 'Lea');
    await start();
    await openComments();
    expect(box()).toHaveValue('');
    expect(JSON.stringify(window.localStorage)).not.toContain('Only for Kim');
  });
});

describe('a new version of the app', () => {
  const newVersion = async () => {
    happens('hub.update_ready', {});
    await wait(6000);
  };
  it('loads at once when nothing would be lost, words being kept', async () => {
    await start();
    await openComments();
    type('Half a thought');
    await tap('Close comments');
    await newVersion();
    await tap(/New version/);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('asks first when a recording would be lost', async () => {
    await start();
    await openComments();
    await record(61);
    await tap('Close comments');
    await tap('Keep it for later');
    await newVersion();
    await tap(/New version/);
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByRole('alertdialog')).toHaveTextContent("Your voice comment isn't posted yet");
    await tap('Not now');
    expect(reload).not.toHaveBeenCalled();
    await tap(/New version/);
    await tap('Reload', screen.getByRole('alertdialog'));
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

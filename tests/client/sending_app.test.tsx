// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bitsApi } from '../../src/api/client.ts';
import { App } from '../../src/App.tsx';
import type { InlineCameraViewfinder } from '../../src/components/InlineCameraViewfinder.tsx';
import { clearDrafts } from '../../src/utils/drafts.ts';
import * as saving from '../../src/utils/saveToPhone.ts';
import { happens, installServer, lost, server, wait } from './appServer.ts';

const PICTURE = 'data:image/jpeg;base64,/9j/real';
let nextPicture = PICTURE;

/** The camera itself is tested in inline_camera.test.tsx. Here it only has to hand over a capture. */
vi.mock('../../src/components/InlineCameraViewfinder.tsx', () => ({
  canUseInlineCamera: () => true,
  InlineCameraViewfinder: ({ mode, onCapture }: React.ComponentProps<typeof InlineCameraViewfinder>) => (
    <button
      onClick={() =>
        onCapture(
          mode === 'photo'
            ? { kind: 'photo', mediaUrl: nextPicture, proxyDataUrl: nextPicture }
            : { kind: 'video', mediaUrl: PICTURE, videoUrl: 'blob:http://localhost/clip', durationSec: 3 }
        )
      }
    >
      take {mode}
    </button>
  ),
}));

/** Making the finished video is tested in studio_engine.test.ts. Here it only has to hand one over. */
vi.mock('../../src/studio/engine.ts', async () => {
  const { createProject } = await import('../../src/studio/timeline.ts');
  class StudioEngine {
    soundLost = false;
    open = async () => createProject({ sourceId: 'a', durationSec: 3, soundSec: 3 });
    make = async () => ({ file: new Blob(['finished'], { type: 'video/mp4' }), posterUrl: PICTURE, durationSec: 3 });
    setProject() {}
    pause() {}
    dispose() {}
  }
  return { StudioEngine, MakeError: class extends Error {}, RefusedFile: class extends Error {} };
});

beforeAll(() => {
  vi.useFakeTimers();
  MotionGlobalConfig.skipAnimations = true;
});
afterAll(() => {
  vi.useRealTimers();
  MotionGlobalConfig.skipAnimations = false;
});

let upload: ReturnType<typeof vi.spyOn>;
let finishUpload: (() => void) | null;

beforeEach(() => {
  nextPicture = PICTURE;
  window.localStorage.clear();
  clearDrafts();
  installServer();
  URL.createObjectURL = vi.fn(() => 'blob:http://localhost/finished');
  URL.revokeObjectURL = vi.fn();
  server.prompt = {
    id: 'q1', question: 'What is in front of you?', windowMinutes: 10, secondsRemaining: 500,
    locked: true, answeredBy: ['kim'], responses: [],
  };
  const answerFetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) =>
    String(url).startsWith('blob:') ? new Response(new Blob(['clip'], { type: 'video/mp4' })) : answerFetch(url, init)
  );
  finishUpload = null;
  upload = vi.spyOn(bitsApi, 'uploadMedia').mockImplementation(async (media, onProgress) => {
    if (finishUpload) {
      onProgress?.(0.4);
      await new Promise<void>((done) => (finishUpload = done));
    }
    return { mediaKey: `key-${media.kind}`, mediaUrl: `/media/${media.kind}` } as never;
  });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const start = async () => {
  render(<App />);
  await wait(3000);
};
const tap = async (name: string | RegExp) => {
  fireEvent.click(screen.getAllByRole('button', { name }).at(-1)!);
  await wait(400);
};
const compose = async (tab: string) => {
  await tap('Share a new Bit');
  await tap(tab);
};

interface Case {
  name: string;
  path: string;
  make: () => Promise<void>;
  send: string;
  uploads: number;
}
const cases: Case[] = [
  {
    name: 'a Talk', path: '/api/posts', send: 'Post', uploads: 0,
    make: async () => {
      await tap('Share a new Bit');
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Dinner?' } });
    },
  },
  { name: 'a photo', path: '/api/posts', send: 'Post', uploads: 1, make: async () => (await compose('Photo'), await tap('take photo')) },
  { name: 'a video', path: '/api/posts', send: 'Post', uploads: 2, make: async () => (await compose('Video'), await tap('take video')) },
  { name: 'a video reply', path: '/api/posts', send: 'Post', uploads: 2, make: async () => (await tap(/comment/i), await tap('Video Reply'), await tap('take video')) },
  {
    name: 'a video from the studio', path: '/api/posts', send: 'Publish', uploads: 2,
    make: async () => (await compose('Video'), await tap('take video'), await tap('Edit in Video Studio')),
  },
  {
    name: 'an answer to the Daily Prompt', path: '/api/prompt/q1/responses', send: 'Post', uploads: 1,
    make: async () => (await tap('Open Daily Prompt'), await tap(/Capture Now/), await tap('take photo')),
  },
  {
    name: 'a reply to an answer', path: '/api/prompt/responses/a1/replies', send: 'Send', uploads: 1,
    make: async () => {
      const kims = { id: 'a1', authorId: 'kim', mediaType: 'photo', mediaUrl: '/media/a1.jpg', timestamp: 'now', visualReplies: [] };
      server.prompt = { ...(server.prompt as object), secondsRemaining: 0, locked: false, responses: [kims] };
      await tap('Open Daily Prompt');
      await wait(1000);
      await tap(/Reply with Photo/);
      await tap('take photo');
    },
  },
];

describe('sending', () => {
  it.each(cases)('$name: a failure says so and keeps it, and trying again never makes two', async ({ path, make, send, uploads }) => {
    await start();
    await make();
    server.instead[path] = { status: 429, body: { error: 'The server is busy. Try again in a moment.' } };
    await tap(send);

    expect(screen.getByRole('alert')).toHaveTextContent('The server is busy. Try again in a moment.');
    expect(screen.getAllByText(/The server is busy/)).toHaveLength(1); // not in a second place as well
    const first = server.sent[path] as { clientId: string };
    expect(first.clientId).toMatch(/^\w{16,}$/);

    delete server.instead[path];
    await tap('Try again');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(server.sent[path]).toEqual(first); // so the server can tell it is the same one
    expect(upload).toHaveBeenCalledTimes(uploads); // nothing is uploaded a second time
    expect(server.calls.filter((c) => c === `POST ${path}`)).toHaveLength(2);
    expect(screen.queryByRole('button', { name: send })).toBeNull();
  });

  it.each(cases.filter((c) => c.uploads > 0))('$name: shows how far it is', async ({ make, send }) => {
    await start();
    await make();
    finishUpload = () => {};
    await tap(send);
    expect(screen.getByRole('progressbar', { name: 'Sending' })).toBeInTheDocument();
    expect(screen.getByText(/^Sending \d+%$/)).toBeInTheDocument();
  });

  it.each(cases.filter((c) => /video/.test(c.name)))('$name: friends get the recording itself, its cover and its length', async ({ make, send }) => {
    await start();
    await make();
    await tap(send);
    expect(server.posts[0]).toMatchObject({
      authorId: 'sam', videoUrl: '/media/key-video', mediaUrl: '/media/key-photo', durationSec: 3,
    });
  });

  it('a video as an answer to the Daily Prompt: friends get the recording itself, its cover and its length', async () => {
    await start();
    await tap('Open Daily Prompt');
    await tap(/Capture Now/);
    await tap('Video');
    await tap('take video');
    await tap('Post');
    expect((server.prompt as { responses: object[] }).responses[0]).toMatchObject({
      authorId: 'sam', mediaType: 'video', videoUrl: '/media/key-video', mediaUrl: '/media/key-photo', durationSec: 3,
    });
  });

  const loseAnswersOf = (path: string) =>
    (server.onTheWay = (call) => (call === `POST ${path}` ? { back: lost() } : undefined));
  const MAYBE = 'It may already be posted. Trying again never posts it twice.';
  const AFTER_ALL = 'Your post went out after all, although no answer came back. Friends can see it.';

  it.each(cases)('$name: says that it may be out when only the answer got lost', async ({ path, make, send }) => {
    await start();
    await make();
    loseAnswersOf(path);
    await tap(send);
    expect(screen.getByRole('alert')).toHaveTextContent(`No connection. Check your internet and try again. ${MAYBE}`);
    server.onTheWay = null;
    const posts = server.posts.length;
    await tap('Try again');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(server.posts).toHaveLength(posts);
  });

  it('does not say so while it is certain that nothing is out', async () => {
    await start();
    await cases[1].make();
    upload.mockRejectedValue(new TypeError('Failed to fetch'));
    await tap('Post');
    expect(screen.getByRole('alert')).toHaveTextContent('No connection.');
    expect(screen.getByRole('alert')).not.toHaveTextContent(MAYBE);
  });

  it('tells you when what you threw away was posted after all, and leads there', async () => {
    await start();
    await cases[0].make();
    loseAnswersOf('/api/posts');
    await tap('Post');
    server.offline = true;
    await tap('Cancel');
    await tap('Discard');
    await wait(3000);
    expect(screen.queryByText(AFTER_ALL)).toBeNull(); // nobody can know yet
    server.offline = false;
    server.onTheWay = null;
    await wait(12_000);
    expect(screen.getByRole('alert')).toHaveTextContent(AFTER_ALL);
    await tap('Open');
    expect(screen.getByTestId('pushed-screen')).toHaveTextContent('Dinner?');
    expect(screen.queryByText(AFTER_ALL)).toBeNull();
  });

  it('says nothing when it really was not posted', async () => {
    await start();
    await cases[0].make();
    server.onTheWay = (call) => (call === 'POST /api/posts' ? { there: lost() } : undefined);
    await tap('Post');
    server.onTheWay = null;
    await tap('Cancel');
    await tap('Discard');
    await wait(12_000);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(server.calls.filter((c) => c.startsWith('GET /api/feed')).length).toBeLessThan(4); // looked for it once
  });

  describe('when it was changed before it was sent again', () => {
    const question = () => screen.queryByRole('alertdialog', { name: 'Already posted' });
    const write = (words: string) => fireEvent.change(screen.getByRole('textbox'), { target: { value: words } });
    const mine = () => server.posts.filter((p) => p.authorId === 'sam');
    const postedWithoutAnswer = async ({ make, send, path }: Case) => {
      server.posts = server.posts.filter((p) => p.authorId !== 'sam');
      await start();
      await make();
      loseAnswersOf(path);
      await tap(send);
      server.onTheWay = null;
    };

    it('just goes out when the first one never arrived', async () => {
      server.posts = server.posts.filter((p) => p.authorId !== 'sam');
      await start();
      await cases[0].make();
      server.onTheWay = (call) => (call === 'POST /api/posts' ? { there: lost() } : undefined);
      await tap('Post');
      server.onTheWay = null;
      write('Lunch?');
      await tap('Post');
      expect(question()).toBeNull();
      expect(mine().map((p) => p.text)).toEqual(['Lunch?']);
      expect(screen.queryByRole('dialog', { name: 'New Bit' })).toBeNull();
    });

    it('says that a Talk is out already, and gives that one the new words', async () => {
      await postedWithoutAnswer(cases[0]);
      write('Lunch?');
      await tap('Post');
      expect(mine().map((p) => p.text)).toEqual(['Dinner?']); // not two
      expect(question()).toHaveTextContent('Your Talk went out the first time. Friends see it with the old words.');
      await tap('Change the words');
      expect(mine().map((p) => p.text)).toEqual(['Lunch?']);
      expect(screen.queryByRole('dialog', { name: 'New Bit' })).toBeNull();
      expect(screen.getByText('Words changed')).toBeInTheDocument();
      expect(screen.getAllByText('Lunch?')).not.toHaveLength(0);
      await wait(12_000);
      expect(screen.queryByText(AFTER_ALL)).toBeNull(); // said already
    });

    it.each([
      ['', 'A walk', 'Friends see it without a caption.', 'Add the caption'],
      ['A walk', 'A long walk', 'Friends see it with the old caption.', 'Change the caption'],
      ['A walk', '', 'Friends see it with the old caption.', 'Remove the caption'],
    ])('a photo with "%s" that became "%s": the caption of the one that is out', async (before, now, says, button) => {
      await postedWithoutAnswer({ ...cases[1], make: async () => (await cases[1].make(), write(before)) });
      write(now);
      await tap('Post');
      expect(question()).toHaveTextContent(`Your photo went out the first time. ${says}`);
      await tap(button);
      expect(mine()).toHaveLength(1);
      expect(mine()[0].caption ?? '').toBe(now);
    });

    it('leaves it as it is when that is enough', async () => {
      await postedWithoutAnswer(cases[0]);
      write('Lunch?');
      await tap('Post');
      await tap('Leave it as it is');
      expect(mine().map((p) => p.text)).toEqual(['Dinner?']);
      expect(screen.queryByRole('dialog', { name: 'New Bit' })).toBeNull();
      expect(screen.getAllByText('Dinner?')).not.toHaveLength(0);
      expect(screen.queryByText(/^Posted/)).toBeNull();
    });

    it('a tap beside the question changes nothing, and the next one asks again', async () => {
      await postedWithoutAnswer(cases[0]);
      write('Lunch?');
      await tap('Post');
      await wait(550); // sooner, Overlay ignores it as the rest of a double tap
      fireEvent.click(question()!.parentElement!);
      await wait(400);
      expect(question()).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByRole('textbox')).toHaveValue('Lunch?');
      expect(mine().map((p) => p.text)).toEqual(['Dinner?']);
      await tap('Post');
      expect(question()).not.toBeNull();
    });

    it('asks nothing when the words are what they were again', async () => {
      await postedWithoutAnswer(cases[0]);
      write('Lunch?');
      write('Dinner?');
      await tap('Post');
      expect(question()).toBeNull();
      expect(mine().map((p) => p.text)).toEqual(['Dinner?']);
      expect(screen.queryByRole('dialog', { name: 'New Bit' })).toBeNull();
    });

    it('knows that the new words arrived when only that answer got lost', async () => {
      await postedWithoutAnswer(cases[0]);
      write('Lunch?');
      await tap('Post');
      server.onTheWay = (call) => (call.startsWith('PATCH') ? { back: lost() } : undefined);
      await tap('Change the words');
      expect(screen.getByRole('alert')).toHaveTextContent('No connection.');
      expect(screen.getByRole('textbox')).toHaveValue('Lunch?');
      server.onTheWay = null;
      await tap('Try again');
      expect(question()).toBeNull();
      expect(mine().map((p) => p.text)).toEqual(['Lunch?']);
    });

    const another = async () => (await tap('Retake'), await tap('Discard'), await tap('take photo'));
    it('another photo takes the place of the first only when you say so', async () => {
      await postedWithoutAnswer(cases[1]);
      const [first] = mine();
      server.uploads['key-second'] = 'photo';
      vi.mocked(bitsApi.uploadMedia).mockResolvedValue({ mediaKey: 'key-second', mediaUrl: '/media/second' } as never);
      nextPicture = `${PICTURE}/second`;
      await another();
      await tap('Post');
      expect(mine()).toEqual([first]);
      expect(question()).toHaveTextContent('Your photo went out the first time, as it was before you changed it.');
      await tap('Delete it and post this one');
      expect(mine()).toHaveLength(1);
      expect(mine()[0].id).not.toBe(first.id);
      expect(mine()[0].mediaUrl).toBe('/media/key-second');
      expect(screen.getByText('Posted photo')).toBeInTheDocument();
    });

    it('keeps this one when the connection goes after the first was deleted', async () => {
      await postedWithoutAnswer(cases[1]);
      nextPicture = `${PICTURE}/second`;
      await another();
      await tap('Post');
      server.onTheWay = (call) => (call === 'POST /api/posts' ? { there: lost() } : undefined);
      await tap('Delete it and post this one');
      expect(mine()).toEqual([]);
      expect(screen.getByRole('alert')).toHaveTextContent('No connection.');
      server.onTheWay = null;
      await tap('Try again');
      expect(question()).toBeNull();
      expect(mine()).toHaveLength(1);
      expect(screen.queryByRole('dialog', { name: 'New Bit' })).toBeNull();
    });

    it('the first leaves the screen at once, also when the feed has it by now', async () => {
      server.posts = [];
      await postedWithoutAnswer({ ...cases[1], make: async () => (await cases[1].make(), write('The first')) });
      happens('feed.new_post', { postId: 'gone-already', authorId: 'kim' }); // so the app looks at the feed again
      await wait(6000);
      expect(screen.getByText('The first', { selector: 'p, span' })).toBeInTheDocument(); // under the sheet
      nextPicture = `${PICTURE}/second`;
      await another();
      write('The second');
      await tap('Post');
      await tap('Delete it and post this one');
      expect(screen.queryByText('The first')).toBeNull();
      expect(screen.getByText('The second')).toBeInTheDocument();
    });

    it('posts this one also when the first was deleted on another phone meanwhile', async () => {
      await postedWithoutAnswer(cases[1]);
      nextPicture = `${PICTURE}/second`;
      await another();
      await tap('Post');
      server.posts = [];
      await tap('Delete it and post this one');
      expect(mine()).toHaveLength(1);
      expect(screen.queryByRole('dialog', { name: 'New Bit' })).toBeNull();
    });

    it('keeps the first photo when you say so, and this one is not posted', async () => {
      await postedWithoutAnswer(cases[1]);
      const [first] = mine();
      nextPicture = `${PICTURE}/second`;
      await another();
      await tap('Post');
      await tap('Keep the first one');
      expect(mine()).toEqual([first]);
      expect(screen.queryByRole('dialog', { name: 'New Bit' })).toBeNull();
    });

    it('a photo is something else than the Talk before it: both are posted, and you hear of both', async () => {
      await postedWithoutAnswer(cases[0]);
      write('');
      await tap('Photo');
      await tap('take photo');
      await tap('Post');
      expect(question()).toBeNull();
      expect(mine().map((p) => p.type)).toEqual(['photo', 'discussion']);
      await wait(3000);
      expect(screen.getByRole('alert')).toHaveTextContent(AFTER_ALL);
    });

    it('a video that went out is not posted again from the studio', async () => {
      await postedWithoutAnswer(cases[2]);
      const [first] = mine();
      await tap('Edit in Video Studio');
      await tap('Publish');
      expect(mine()).toEqual([first]);
      expect(question()).toHaveTextContent('Your video went out the first time, as it was before you changed it.');
    });

    it('a second reply to an answer takes the place of the first only when you say so', async () => {
      const replies = () => (server.prompt as { responses: { visualReplies: { id: string }[] }[] }).responses[0].visualReplies;
      await postedWithoutAnswer(cases[6]);
      const [first] = replies();
      nextPicture = `${PICTURE}/second`;
      await another();
      await tap('Send');
      expect(replies()).toEqual([first]);
      expect(question()).toHaveTextContent('Your reply went out the first time, as it was before you changed it.');
      await tap('Delete it and send this one');
      expect(replies()).toHaveLength(1);
      expect(replies()[0].id).not.toBe(first.id);
    });

    it('signing out elsewhere ends the question, and the next account can post', async () => {
      await postedWithoutAnswer(cases[0]);
      write('Lunch?');
      await tap('Post');
      server.signedIn = false;
      await wait(12_000);
      expect(question()).toBeNull();
      fireEvent.change(screen.getByLabelText('Handle'), { target: { value: 'sam' } });
      fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password 1' } });
      fireEvent.submit(screen.getByLabelText('Handle').closest('form')!);
      await wait(3000);
      await tap('Share a new Bit');
      write('Hello again');
      await tap('Post');
      expect(mine().map((p) => p.text)).toContain('Hello again');
    });
  });

  it.each(cases.filter((c) => c.name === 'a video reply'))('$name to a post that is gone meanwhile says so, and can only be saved', async ({ make, send }) => {
    vi.spyOn(saving, 'fetchForSaving').mockResolvedValue(new File(['v'], 'bits.mp4'));
    vi.spyOn(saving, 'saveToPhone').mockResolvedValue('saved');
    await start();
    await make();
    server.posts = [];
    await tap(send);
    expect(screen.getByRole('alert')).toHaveTextContent('This post is gone.');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.getByRole('button', { name: send })).toBeDisabled();
    await tap('Save your video');
    expect(saving.saveToPhone).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Video saved')).toBeInTheDocument();
  });

  it('forgets a failure together with what was thrown away', async () => {
    await start();
    await cases[0].make();
    server.instead['/api/posts'] = { status: 500, body: { error: 'No.' } };
    await tap('Post');
    await tap('Cancel');
    await tap('Discard');
    await tap('Share a new Bit');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

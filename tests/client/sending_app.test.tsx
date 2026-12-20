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
import { installServer, lost, server, wait } from './appServer.ts';

const PICTURE = 'data:image/jpeg;base64,/9j/real';

/** The camera itself is tested in inline_camera.test.tsx. Here it only has to hand over a capture. */
vi.mock('../../src/components/InlineCameraViewfinder.tsx', () => ({
  canUseInlineCamera: () => true,
  InlineCameraViewfinder: ({ mode, onCapture }: React.ComponentProps<typeof InlineCameraViewfinder>) => (
    <button
      onClick={() =>
        onCapture(
          mode === 'photo'
            ? { kind: 'photo', mediaUrl: PICTURE, proxyDataUrl: PICTURE }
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
  { name: 'a video reply', path: '/api/posts', send: 'Post', uploads: 2, make: async () => (await tap('Video Reply'), await tap('take video')) },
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

  it('changed words are something new', async () => {
    await start();
    await cases[0].make();
    server.instead['/api/posts'] = { status: 500, body: { error: 'No.' } };
    await tap('Post');
    const first = server.sent['/api/posts'] as { clientId: string };
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Lunch?' } });
    await tap('Post');
    expect((server.sent['/api/posts'] as { clientId: string }).clientId).not.toBe(first.clientId);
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

  it('tells you when the words you changed were out already', async () => {
    await start();
    await cases[0].make();
    loseAnswersOf('/api/posts');
    await tap('Post');
    server.onTheWay = null;
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Lunch?' } });
    await tap('Post');
    await wait(3000);
    expect(server.posts.slice(0, 2).map((p) => p.text)).toEqual(['Lunch?', 'Dinner?']);
    expect(screen.getByRole('alert')).toHaveTextContent(AFTER_ALL);
    await tap('Open');
    expect(screen.getByTestId('pushed-screen')).toHaveTextContent('Dinner?');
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

// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bitsApi } from '../../src/api/client.ts';
import { App } from '../../src/App.tsx';
import type { InlineCameraViewfinder } from '../../src/components/InlineCameraViewfinder.tsx';
import { after, happens, installServer, person, server, wait } from './appServer.ts';

const PICTURE = 'data:image/jpeg;base64,/9j/real';

/** The camera itself is tested in inline_camera.test.tsx. Here it only has to hand over a capture. */
vi.mock('../../src/components/InlineCameraViewfinder.tsx', () => ({
  canUseInlineCamera: () => true,
  InlineCameraViewfinder: ({ mode, onCapture, heading }: React.ComponentProps<typeof InlineCameraViewfinder>) => (
    <div>
      {heading}
      <button onClick={() => onCapture({ kind: 'photo', mediaUrl: PICTURE, proxyDataUrl: PICTURE })}>take {mode}</button>
    </div>
  ),
}));

const answer = (id: string, authorId: string) => ({
  id, authorId, mediaType: 'photo', mediaUrl: `/media/${id}.jpg`, timestamp: 'now', visualReplies: [],
});
/** The same shapes as the real server's GET /api/prompt/today. */
const locked = (secondsRemaining: number, ...answeredBy: string[]) => ({
  id: 'q1', question: 'What is in front of you?', windowMinutes: 10, secondsRemaining, locked: true, answeredBy, responses: [],
});
const open = (secondsRemaining: number, ...responses: ReturnType<typeof answer>[]) => ({
  ...locked(secondsRemaining, ...responses.map((r) => r.authorId)), locked: false, responses,
});
const viewer = () => screen.getByRole('button', { name: 'Close prompt viewer' }).closest<HTMLElement>('.absolute.inset-0')!;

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
  installServer();
  server.circle = [person('kim', 'Kim'), person('lea', 'Lea'), person('tom', 'Tom')];
  vi.spyOn(bitsApi, 'uploadMedia').mockResolvedValue({ mediaKey: 'key-photo', mediaUrl: '/media/key-photo' } as never);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const start = async (prompt: unknown) => {
  server.prompt = prompt;
  render(<App />);
  await wait(3000);
};
const tap = async (name: string | RegExp) => {
  fireEvent.click(screen.getAllByRole('button', { name }).at(-1)!);
  await wait(400);
};

describe('before you have answered', () => {
  it('names who has answered, with no picture of any kind', async () => {
    await start(locked(400, 'kim'));
    await tap('Open Daily Prompt');
    expect(within(viewer()).getByText(/Kim has answered\./)).toBeInTheDocument();
    expect(viewer().querySelector('img, video, [style*="url("]')).toBeNull();

    server.prompt = locked(390, 'kim', 'lea', 'tom');
    happens('prompt.answers', { promptId: 'q1', authorId: 'lea' });
    await wait(6000);
    expect(within(viewer()).getByText(/Kim, Lea and Tom have answered\./)).toBeInTheDocument();
    expect(viewer().querySelector('img, video')).toBeNull();
  });

  it('says nothing about answers when there are none yet', async () => {
    await start(locked(400));
    await tap('Open Daily Prompt');
    expect(within(viewer()).queryByText(/answered/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Capture Now' })).toBeInTheDocument();
  });

  it('opens by itself when the time is up, also after a moment without a connection', async () => {
    await start(locked(8, 'kim'));
    await tap('Open Daily Prompt');
    server.offline = true;
    await wait(7000);
    expect(screen.queryByText(/No one in your circle answered/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Capture Now' })).toBeNull(); // too late for that

    server.offline = false;
    server.prompt = open(0, answer('a1', 'kim'));
    await wait(7000);
    expect(screen.getByText('1 / 1')).toBeInTheDocument();
    expect(screen.getByAltText('Daily prompt moment')).toHaveAttribute('src', '/media/a1.jpg');
  });

  it('shows friends\' answers as soon as your own is sent', async () => {
    await start({ ...locked(400), responses: [answer('a1', 'kim')] }); // the server keeps them back until then
    await tap('Open Daily Prompt');
    await tap('Capture Now');
    await tap('take photo');
    await tap('Post');
    await wait(1000);
    expect(screen.getByText('1 / 2')).toBeInTheDocument();
    expect(server.sent['/api/prompt/q1/responses']).toMatchObject({ mediaType: 'photo', mediaKey: 'key-photo' });
  });
});

describe('the notice that a prompt has started', () => {
  const NOTICE = /Daily Prompt · .* to answer/;
  /** The line is bad while the prompt starts, and good again some time later. */
  const hearOfIt = async (prompt: unknown) => {
    await start(null);
    expect(screen.queryByRole('button', { name: 'Open Daily Prompt' })).toBeNull();
    server.offline = true;
    happens('prompt.triggered', { promptId: 'q1' });
    await wait(6000);
    server.prompt = prompt;
    server.offline = false;
    await wait(5200);
  };

  it('appears while the app is open, with the time that is left', async () => {
    await start(null);
    server.prompt = locked(597);
    happens('prompt.triggered', { promptId: 'q1' });
    await wait(5200);
    expect(screen.getByText('Daily Prompt · 09:57 to answer')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open Daily Prompt' })).toHaveTextContent(/^0?9:5\d$/);
  });

  it('counts from the clock of the server, also when the app hears of it late', async () => {
    await hearOfIt(locked(87));
    expect(screen.getByText('Daily Prompt · 01:27 to answer')).toBeInTheDocument();
  });

  it.each([
    ['the time is up', open(0, answer('a1', 'kim'))],
    ['you have answered on another phone', open(300, answer('a9', 'sam'))],
  ])('does not appear when %s by then', async (_when, prompt) => {
    await hearOfIt(prompt);
    expect(screen.getByRole('button', { name: 'Open Daily Prompt' })).toHaveTextContent('See answers');
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it('never promises time that went by while the answer was on its way', async () => {
    await start(null);
    server.prompt = locked(100);
    server.onTheWay = (call) => (call === 'GET /api/prompt/today' ? { back: after(40_000) } : undefined);
    happens('prompt.triggered', { promptId: 'q1' });
    await wait(45_500);
    const left = screen.getByRole('button', { name: 'Open Daily Prompt' }).textContent!;
    expect(left).toMatch(/^(00:5\d|01:00)$/);
    expect(screen.getByText(NOTICE)).toHaveTextContent(/· (00:5\d|01:00) to answer/);
  });
});

describe('when the next prompt starts while you are answering', () => {
  it('never sends what was made for one question as the answer to another', async () => {
    await start(locked(400));
    await tap('Open Daily Prompt');
    await tap('Capture Now');
    await tap('take photo');

    server.prompt = { ...locked(600), id: 'q2', question: 'Who do you miss?' };
    happens('prompt.triggered', { promptId: 'q2' });
    await wait(6000);

    expect(screen.queryByText('Who do you miss?')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Post' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Save to your phone' })).toBeInTheDocument();
    expect(server.calls.filter((c) => c.endsWith('/responses'))).toEqual([]);
  });

  it('keeps to the question it was made for when that happens during the upload', async () => {
    await start(locked(400));
    await tap('Open Daily Prompt');
    await tap('Capture Now');
    await tap('take photo');
    let uploaded = () => {};
    vi.mocked(bitsApi.uploadMedia).mockReturnValueOnce(
      new Promise((done) => (uploaded = () => done({ mediaKey: 'key-photo', mediaUrl: '/media/key-photo' } as never)))
    );
    await tap('Post');
    server.prompt = { ...locked(600), id: 'q2', question: 'Who do you miss?' };
    happens('prompt.triggered', { promptId: 'q2' });
    await wait(6000);
    uploaded();
    await wait(1000);

    expect(server.calls.filter((c) => c.endsWith('/responses'))).toEqual(['POST /api/prompt/q1/responses']);
    expect(screen.getByText('The next prompt has started')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save to your phone' })).toBeInTheDocument();
  });
});

describe('when the server refuses for good what you made', () => {
  const refuses = (path: string, status: number, error: string) => {
    server.instead[path] = { status, body: { error } };
  };
  const offersOnlyToSave = () => {
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Post' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Save to your phone' })).toBeInTheDocument();
  };

  it('lets you keep an answer that came too late by the clock of the server', async () => {
    await start(locked(400, 'kim'));
    await tap('Open Daily Prompt');
    await tap('Capture Now');
    await tap('take photo');
    refuses('/api/prompt/q1/responses', 410, 'The 10 minutes are up, so answers are closed');
    server.prompt = open(0, answer('a1', 'kim'));
    await tap('Post');
    await wait(1000);
    offersOnlyToSave();
    expect(screen.getByText('The 10 minutes are up')).toBeInTheDocument();

    await tap('See answers');
    await tap('Discard');
    expect(screen.getByText('1 / 1')).toBeInTheDocument();
    await tap(/^Reply with/); // what went wrong with the answer is over
    expect(screen.getByRole('button', { name: 'take photo' })).toBeInTheDocument();
  });

  it('lets you keep an answer when you have answered on another phone already', async () => {
    await start(locked(400));
    await tap('Open Daily Prompt');
    await tap('Capture Now');
    await tap('take photo');
    refuses('/api/prompt/q1/responses', 409, 'You already answered today’s prompt');
    server.prompt = open(390, answer('a9', 'sam'));
    await tap('Post');
    await wait(1000);
    offersOnlyToSave();
    expect(screen.getByText('You already answered today’s prompt')).toBeInTheDocument();
  });

  it('lets you keep a reply when the answer has been deleted', async () => {
    await start(open(0, answer('a1', 'kim')));
    await tap('Open Daily Prompt');
    await tap(/^Reply with/);
    await tap('take photo');
    refuses('/api/prompt/responses/a1/replies', 404, "This answer isn't available any more.");
    await tap('Send');
    await wait(1000);
    offersOnlyToSave();
    expect(screen.getByText("This answer isn't available any more.")).toBeInTheDocument();
  });

  it('still offers another try when only the connection is gone', async () => {
    await start(locked(400));
    await tap('Open Daily Prompt');
    await tap('Capture Now');
    await tap('take photo');
    server.offline = true;
    await tap('Post');
    await wait(1000);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save to your phone' })).toBeNull();
  });
});

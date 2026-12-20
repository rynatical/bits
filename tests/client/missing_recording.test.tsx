// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioBubble, HeroAudioPlayer } from '../../src/components/AudioBubble.tsx';
import { installServer, server, wait as waitAtOnce } from './appServer.ts';
import { installFiles } from './fakeFiles.ts';
import { installFakePlayback } from './fakeMedia.ts';

const wait = async (ms: number) => {
  const step = ms > 2000 ? 200 : 20;
  for (let left = ms; left > 0; left -= step) await waitAtOnce(Math.min(step, left));
};
const online = () => act(async () => void window.dispatchEvent(new Event('online')));

let files: ReturnType<typeof installFiles>;
let playback: ReturnType<typeof installFakePlayback>;
beforeEach(() => {
  vi.useFakeTimers();
  installServer();
  server.takes = 20;
  playback = installFakePlayback();
  files = installFiles();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  playback.restore();
  vi.useRealTimers();
});

const memo = { audioUrl: '/media/memo.m4a', durationSec: 10, bars: [30, 60, 90] };
const PLAYERS: [string, React.ReactElement][] = [
  ['the large player', <HeroAudioPlayer {...memo} />],
  ['the player under a text', <HeroAudioPlayer {...memo} variant="inline" />],
  ['the bubble', <AudioBubble {...memo} />],
];
const play = () => screen.queryByRole('button', { name: /^play/i });
const tryAgain = () => screen.queryByRole('button', { name: 'Try again' });

describe.each(PLAYERS)('a recording in %s', (_, player) => {
  it('that does not come says so, and can be played once there is a connection again', async () => {
    server.offline = true;
    render(player);
    fireEvent.click(play()!);
    await wait(500);
    expect(screen.getByText("This recording hasn't loaded yet.")).toBeInTheDocument();
    expect(play()).toBeNull();

    await wait(60_000);
    server.offline = false;
    await online();
    await wait(300);
    expect(screen.queryByText(/hasn't loaded/)).toBeNull();
    expect(playback.playing.size).toBe(0); // not all of a sudden, long after the tap
    fireEvent.click(play()!);
    await wait(100);
    expect(playback.audible()).toHaveLength(1);
  });

  it('plays as soon as another try works', async () => {
    server.offline = true;
    render(player);
    fireEvent.click(play()!);
    await wait(5000);
    server.offline = false;
    fireEvent.click(tryAgain()!);
    await wait(800);
    expect(playback.audible()).toHaveLength(1);
    expect(screen.queryByText(/hasn't loaded/)).toBeNull();
  });

  it('that is gone says so, without a button that can do nothing', async () => {
    server.files['/media/memo.m4a'] = 'gone';
    render(player);
    fireEvent.click(play()!);
    await wait(500);
    expect(screen.getByText("This recording isn't available any more.")).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText(/Tap to/)).toBeNull();
  });

  it('only blames the phone when the recording is there', async () => {
    files.unusable.add('/media/memo.m4a');
    render(player);
    fireEvent.click(play()!);
    await wait(500);
    expect(screen.getByText("This recording can't play on this phone.")).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says that it loads while nothing is to be heard yet', async () => {
    files.takes = 5000;
    render(player);
    fireEvent.click(play()!);
    await wait(1500);
    expect(screen.getByText('Loading…')).toBeInTheDocument();
    await wait(4000);
    expect(screen.queryByText('Loading…')).toBeNull();
  });
});

describe.each(PLAYERS.slice(0, 2))('%s', (_, player) => {
  const button = () => screen.getByRole('button');
  const tap = () => {
    fireEvent.pointerDown(button(), { pointerId: 1, clientX: 50, clientY: 50 });
    fireEvent.pointerUp(button(), { pointerId: 1, clientX: 50, clientY: 50 });
    fireEvent.click(button(), { detail: 1 }); // as every browser does after a tap
  };

  it('works with a click alone, as a screen reader or a script does it', async () => {
    render(player);
    fireEvent.click(button());
    await wait(100);
    expect(playback.audible()).toHaveLength(1);
    fireEvent.click(button());
    await wait(100);
    expect(playback.audible()).toHaveLength(0);
  });

  it('counts the click that follows a tap only once', async () => {
    render(player);
    tap();
    await wait(1000);
    expect(playback.audible()).toHaveLength(1);
    tap();
    await wait(100);
    expect(playback.audible()).toHaveLength(0);
  });

  it.each([' ', 'Enter'])('works with the keyboard: "%s"', async (key) => {
    render(player);
    fireEvent.keyDown(button(), { key });
    await wait(100);
    expect(playback.audible()).toHaveLength(1);
  });

  it('does not start when a swipe ends on it', async () => {
    render(player);
    fireEvent.pointerDown(button(), { pointerId: 1, clientX: 50, clientY: 100 });
    fireEvent.pointerMove(button(), { pointerId: 1, clientX: 52, clientY: 160 });
    fireEvent.pointerUp(button(), { pointerId: 1, clientX: 52, clientY: 160 });
    fireEvent.click(button(), { detail: 1 });
    await wait(100);
    expect(playback.playing.size).toBe(0);
  });
});

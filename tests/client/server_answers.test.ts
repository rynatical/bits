// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bitsApi, BitsApiError } from '../../src/api/client.ts';
import { onWorthTrying } from '../../src/utils/connection.ts';
import { installServer, server } from './appServer.ts';

const PHOTO = '/media/p.jpg';
const failure = (asking: Promise<unknown>) =>
  asking.then(
    () => Promise.reject(new Error('it worked')),
    (err: unknown) => err as BitsApiError
  );

beforeEach(() => {
  vi.useFakeTimers();
  installServer();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a server that does not answer as usual', () => {
  it('can ask to be left alone for a while', async () => {
    server.failing = { status: 429, waitSec: 12 };
    expect(await failure(bitsApi.getFeed())).toMatchObject({ status: 429, retryAfterMs: 12_000 });
    server.failing = { status: 429 };
    expect((await failure(bitsApi.getFeed())).retryAfterMs).toBeUndefined();
  });

  it('is given up on after twenty seconds of silence, without blaming the internet', async () => {
    server.silent = true;
    let err: BitsApiError | null = null;
    void failure(bitsApi.getFeed()).then((e) => (err = e));
    await vi.advanceTimersByTimeAsync(19_000);
    expect(err).toBeNull();
    await vi.advanceTimersByTimeAsync(2000);
    expect(err).toMatchObject({ status: 0 });
    expect(err!.message).toBe("bits can't be reached right now. Try again in a minute.");
  });

  it('never cuts short what is being sent: it might arrive twice then', async () => {
    server.silent = true;
    let over = false;
    void failure(bitsApi.addComment('p1', { type: 'text', text: 'Hello' })).finally(() => (over = true));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(over).toBe(false);
  });

  it('is back as soon as it answers anything itself, but not when only a page in front of it answers', async () => {
    const back = vi.fn();
    const stop = onWorthTrying(back);
    server.offline = true;
    await failure(bitsApi.getFeed());
    await vi.advanceTimersByTimeAsync(15_000);
    server.offline = false;
    server.restarting = true;
    await failure(bitsApi.getFeed());
    expect(back).not.toHaveBeenCalled();
    server.restarting = false;
    await bitsApi.getFeed();
    expect(back).toHaveBeenCalledOnce();
    stop();
  });
});

describe('asking whether a photo, video or recording is still there', () => {
  it('knows a file that is there from one that is gone', async () => {
    expect(await bitsApi.checkMedia(PHOTO)).toBe('there');
    server.files[PHOTO] = 'gone';
    expect(await bitsApi.checkMedia(PHOTO)).toBe('gone');
    server.files[PHOTO] = 'not yours';
    expect(await bitsApi.checkMedia(PHOTO)).toBe('gone');
  });

  it.each([
    ['no connection', () => (server.offline = true)],
    ['a page from the proxy', () => (server.restarting = true)],
    ['a server fault', () => (server.failing = { status: 500 })],
    ['a busy server', () => (server.failing = { status: 429, waitSec: 5 })],
    ['a wifi that wants a sign-in first', () => (server.captured = true)],
    ['a server that says nothing', () => (server.silent = true)],
  ])('does not say "gone" because of %s', async (_, happens) => {
    happens();
    const asking = failure(bitsApi.checkMedia(PHOTO));
    await vi.advanceTimersByTimeAsync(31_000);
    expect(await asking).toBeInstanceOf(BitsApiError);
  });
});

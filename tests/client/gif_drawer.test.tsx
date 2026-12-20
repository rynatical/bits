// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AutoplayGif, GifKeyboardDrawer } from '../../src/components/GifKeyboardDrawer.tsx';

const gif = (id: string) => ({
  id,
  title: id,
  file: { sm: { mp4: { url: `https://static.klipy.com/${id}.mp4`, width: 200, height: 150 } } },
});

const asked = (fetchFn: ReturnType<typeof vi.fn>) =>
  fetchFn.mock.calls.map(([url]) => new URL(String(url)).searchParams.get('q') ?? 'trending');

describe('GIF drawer spends as few provider calls as it can', () => {
  let fetchFn: ReturnType<typeof vi.fn>;
  const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const type = (value: string) =>
    fireEvent.change(screen.getByPlaceholderText('Search KLIPY'), { target: { value } });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv('VITE_GIF_PROVIDER', 'klipy');
    vi.stubEnv('VITE_KLIPY_API_KEY', 'test-key');
    fetchFn = vi.fn(async (url: string) => {
      const q = new URL(url).searchParams.get('q') ?? 'trending';
      return { ok: true, json: async () => ({ data: { data: [gif(q)] } }) };
    });
    vi.stubGlobal('fetch', fetchFn);
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockReturnValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockReturnValue(undefined);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('waits for typing to stop, skips single letters and never repeats a search', async () => {
    render(<GifKeyboardDrawer onSelectGif={vi.fn()} onClose={vi.fn()} />);
    await wait(0);
    expect(asked(fetchFn)).toEqual(['trending']);
    expect(screen.getByText('Powered by KLIPY')).toBeInTheDocument();

    type('c');
    await wait(1000);
    type('ca');
    await wait(300);
    type('cat');
    await wait(390);
    expect(asked(fetchFn)).toEqual(['trending']);
    await wait(20);
    expect(asked(fetchFn)).toEqual(['trending', 'cat']);
    expect(screen.getByLabelText('cat')).toBeInTheDocument();

    type('');
    await wait(1000);
    expect(screen.getByLabelText('trending')).toBeInTheDocument();
    type(' Cat ');
    await wait(1000);
    expect(screen.getByLabelText('cat')).toBeInTheDocument();
    expect(asked(fetchFn)).toEqual(['trending', 'cat']);
  });

  it('says in plain words that GIFs are busy when the limit is used up', async () => {
    fetchFn.mockResolvedValue({ ok: false, status: 429 });
    render(<GifKeyboardDrawer onSelectGif={vi.fn()} onClose={vi.fn()} />);
    await wait(0);
    expect(screen.getByText(/GIFs are busy right now. Try again later/i)).toBeInTheDocument();
  });

  it.each([
    ['GIFs are busy right now.', { ok: false, status: 429 }],
    ["Couldn't load GIFs.", { ok: false, status: 500 }],
  ])('offers to try again: %s', async (problem, bad) => {
    fetchFn.mockResolvedValueOnce(bad);
    render(<GifKeyboardDrawer onSelectGif={vi.fn()} onClose={vi.fn()} />);
    await wait(0);
    expect(screen.getByText(problem, { exact: false })).toBeInTheDocument();
    await wait(60_000);
    expect(asked(fetchFn)).toEqual(['trending']); // never by itself: calls are scarce

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await wait(0);
    expect(screen.getByLabelText('trending')).toBeInTheDocument();
    expect(screen.queryByText(problem, { exact: false })).toBeNull();
    expect(asked(fetchFn)).toEqual(['trending', 'trending']);
  });
});

describe('a GIF that does not load', () => {
  const full = { id: 'g', title: 'Happy dance', provider: 'klipy', mp4Url: 'https://static.klipy.com/g.mp4', webpUrl: 'https://static.klipy.com/g.webp', width: 200, height: 150 } as const;

  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockReturnValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockReturnValue(undefined);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('falls back to its picture, and then to words instead of an empty box', () => {
    const { container, rerender } = render(<AutoplayGif gif={full} />);
    fireEvent.error(container.querySelector('video')!);
    const picture = screen.getByAltText('Happy dance');
    expect(picture).toHaveAttribute('src', full.webpUrl);
    expect(screen.queryByText("This GIF doesn't load")).toBeNull();
    fireEvent.error(picture);
    expect(screen.getByText("This GIF doesn't load")).toBeInTheDocument();
    expect(container.querySelector('video, img')).toBeNull();

    rerender(<AutoplayGif gif={{ ...full, id: 'h', mp4Url: 'https://static.klipy.com/h.mp4' }} />);
    expect(container.querySelector('video')).toHaveAttribute('src', 'https://static.klipy.com/h.mp4');
  });

  it('says so at once when there is no picture either', () => {
    const { container } = render(<AutoplayGif gif={{ ...full, webpUrl: '' }} />);
    fireEvent.error(container.querySelector('video')!);
    expect(screen.getByText("This GIF doesn't load")).toBeInTheDocument();
  });
});

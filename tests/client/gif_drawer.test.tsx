// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GifKeyboardDrawer } from '../../src/components/GifKeyboardDrawer.tsx';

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
});

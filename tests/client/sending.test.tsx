// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bitsApi, BitsApiError } from '../../src/api/client.ts';
import { SendStatus } from '../../src/components/SendStatus.tsx';
import { plainError } from '../../src/utils/plainError.ts';
import { SendJob, useSend } from '../../src/utils/useSend.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** A promise the test finishes by hand. */
function pending<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('useSend', () => {
  it('sends once when the button is tapped twice', async () => {
    const { result } = renderHook(() => useSend());
    const server = pending();
    const work = vi.fn(() => server.promise);

    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    act(() => {
      first = result.current.send({ type: 'discussion', words: 'hello' }, work);
      second = result.current.send({ type: 'discussion', words: 'hello' }, work);
    });
    expect(result.current.status).toEqual({ kind: 'sending', progress: null });
    await act(async () => server.resolve());

    expect(work).toHaveBeenCalledTimes(1);
    expect(await first).toBe(true);
    expect(await second).toBe(false);
    expect(result.current.status).toEqual({ kind: 'idle' });
  });

  it('uses the same id when it tries again, and does not repeat the steps that worked', async () => {
    const { result } = renderHook(() => useSend());
    const jobs: string[] = [];
    const upload = vi.fn(async () => 'key-1');
    let online = false;
    const work = async (job: SendJob) => {
      jobs.push(job.clientId);
      expect(await job.once('blob:photo', upload)).toBe('key-1');
      if (!online) throw new TypeError('Failed to fetch');
    };

    await act(async () => expect(await result.current.send({ type: 'photo', words: 'A' }, work)).toBe(false));
    expect(result.current.status).toEqual({
      kind: 'failed',
      message: 'No connection. Check your internet and try again.',
      final: false,
    });
    online = true;
    await act(async () => expect(await result.current.send({ type: 'photo', words: 'A' }, work)).toBe(true));

    expect(jobs[0]).toMatch(/^[\w-]{8,64}$/);
    expect(jobs[1]).toBe(jobs[0]);
    expect(upload).toHaveBeenCalledTimes(1);

    // The next post is a new one, also when it says the same
    await act(async () => void (await result.current.send({ type: 'photo', words: 'A' }, work)));
    expect(jobs[2]).not.toBe(jobs[0]);
    expect(upload).toHaveBeenCalledTimes(2);
  });

  it('counts as a new version when the words changed after a failure, and keeps the upload', async () => {
    const { result } = renderHook(() => useSend());
    const jobs: string[] = [];
    const upload = vi.fn(async () => 'key-1');
    const work = async (job: SendJob) => {
      jobs.push(job.clientId);
      await job.once('blob:photo', upload);
      if (jobs.length === 1) throw new TypeError('Failed to fetch');
    };
    await act(async () => void (await result.current.send({ type: 'photo', words: 'A' }, work)));
    await act(async () => void (await result.current.send({ type: 'photo', words: 'B' }, work)));
    expect(jobs[1]).toBe(`${jobs[0]}-v2`);
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it('knows every version of one thing, and what is different since then', async () => {
    const { result } = renderHook(() => useSend());
    const jobs: SendJob[] = [];
    const fails = async (job: SendJob) => {
      jobs.push(job);
      throw new TypeError('Failed to fetch');
    };
    const versions = [
      { type: 'photo', made: 'one', words: 'A' },
      { type: 'photo', made: 'one', words: 'B' },
      { type: 'photo', made: 'two', words: 'B' },
      { type: 'photo', made: 'one', words: 'A' },
    ];
    for (const version of versions) await act(async () => void (await result.current.send(version, fails)));
    const [one, two, three, oneAgain] = jobs.map((j) => j.clientId);
    expect([two, three, oneAgain]).toEqual([`${one}-v2`, `${one}-v3`, one]);
    expect(jobs[1].changedSince(one)).toBe('words');
    expect(jobs[2].changedSince(one)).toBe('more');
    expect(jobs[2].changedSince(two)).toBe('more');
    expect(jobs[2].changedSince(three)).toBe('nothing');
    expect(jobs[3].changedSince('never-heard-of')).toBe('more');

    // A Talk is no version of a photo, and what was thrown away has none
    await act(async () => void (await result.current.send({ type: 'discussion', words: 'A' }, fails)));
    expect(jobs[4].clientId).not.toContain(one);
    act(() => result.current.forget());
    await act(async () => void (await result.current.send({ type: 'discussion', words: 'A' }, fails)));
    expect(jobs[5].clientId).not.toContain(jobs[4].clientId);
  });

  it.each([
    [404, true],
    [409, true],
    [410, true],
    [403, false],
    [429, false],
    [500, false],
    [503, false],
  ])('knows whether another try can help after %i', async (status, final) => {
    const { result } = renderHook(() => useSend());
    const refused = async () => Promise.reject(new BitsApiError('No', status));
    await act(async () => void (await result.current.send({ type: 'photo' }, refused)));
    expect(result.current.status).toMatchObject({ kind: 'failed', final });
  });

  it('shows how far it is', async () => {
    const { result } = renderHook(() => useSend());
    const server = pending();
    let job!: SendJob;
    act(() => {
      void result.current.send({ type: 'photo' }, (j) => {
        job = j;
        return server.promise;
      });
    });
    act(() => job.onProgress(0.42));
    expect(result.current.status).toEqual({ kind: 'sending', progress: 0.42 });
    await act(async () => server.resolve());
  });
});

describe('SendStatus', () => {
  it('shows progress while sending, and what went wrong with a way to try again', () => {
    const onRetry = vi.fn();
    const { rerender, container } = render(<SendStatus status={{ kind: 'idle' }} onRetry={onRetry} />);
    expect(container).toBeEmptyDOMElement();

    rerender(<SendStatus status={{ kind: 'sending', progress: 0.42 }} onRetry={onRetry} />);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '42');
    expect(screen.getByText('Sending 42%')).toBeInTheDocument();
    rerender(<SendStatus status={{ kind: 'sending', progress: 1 }} onRetry={onRetry} />);
    expect(screen.getByText('Almost there')).toBeInTheDocument();
    rerender(<SendStatus status={{ kind: 'sending', progress: null }} onRetry={onRetry} />);
    expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');

    rerender(<SendStatus status={{ kind: 'failed', message: 'No connection.' }} onRetry={onRetry} />);
    expect(screen.getByRole('alert')).toHaveTextContent('No connection.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe('plainError', () => {
  it('says what happened without technical words', () => {
    expect(plainError(new TypeError('Failed to fetch'))).toBe('No connection. Check your internet and try again.');
    expect(plainError(new BitsApiError("bits can't be reached right now. Try again in a minute.", 502))).toBe(
      "bits can't be reached right now. Try again in a minute."
    );
    expect(plainError(new BitsApiError('Request failed (HTTP 500)', 500))).toBe('Something went wrong. Please try again.');
    expect(plainError(new BitsApiError('Authentication required', 401))).toBe('You are signed out. Sign in again.');
    expect(plainError(new BitsApiError('That password is not right', 403))).toBe('That password is not right');
    expect(plainError('odd')).toBe('Something went wrong. Please try again.');
  });
});

describe('uploading with progress', () => {
  function stubXhr() {
    const made: any[] = [];
    vi.stubGlobal(
      'XMLHttpRequest',
      class {
        upload: { onprogress?: (e: unknown) => void } = {};
        headers: Record<string, string> = {};
        status = 0;
        responseText = '';
        onload?: () => void;
        onerror?: () => void;
        constructor() {
          made.push(this);
        }
        open(method: string, url: string) {
          Object.assign(this, { method, url });
        }
        setRequestHeader(k: string, v: string) {
          this.headers[k] = v;
        }
        getResponseHeader() {
          return '1';
        }
        send(body: string) {
          Object.assign(this, { body });
        }
      }
    );
    return made;
  }
  const photo = { kind: 'photo', mimeType: 'image/jpeg', dataBase64: 'AAAA' } as const;

  it('reports each part sent and hands back what the server answered', async () => {
    const made = stubXhr();
    const seen: number[] = [];
    const done = bitsApi.uploadMedia(photo, (f) => seen.push(f));
    const xhr = made[0];
    expect(xhr).toMatchObject({ method: 'POST', url: '/api/media/upload', body: JSON.stringify(photo) });
    expect(xhr.headers['X-Bits-Client']).toBe('1');
    xhr.upload.onprogress({ lengthComputable: true, loaded: 25, total: 100 });
    xhr.upload.onprogress({ lengthComputable: true, loaded: 100, total: 100 });
    Object.assign(xhr, { status: 201, responseText: '{"mediaKey":"k.jpg"}' });
    xhr.onload();
    expect(await done).toEqual({ mediaKey: 'k.jpg' });
    expect(seen).toEqual([0.25, 1]);
  });

  it('fails like any other request when the server refuses or the connection is gone', async () => {
    const made = stubXhr();
    const refused = bitsApi.uploadMedia(photo, () => {});
    Object.assign(made[0], { status: 400, responseText: '{"error":"Only live camera captures"}' });
    made[0].onload();
    await expect(refused).rejects.toMatchObject({ status: 400, message: 'Only live camera captures' });

    const offline = bitsApi.uploadMedia(photo, () => {});
    made[1].onerror();
    // The same kind of error as every other request: some screens show its message as it is
    await expect(offline).rejects.toMatchObject({
      name: 'Error',
      status: 0,
      message: 'No connection. Check your internet and try again.',
    });
  });
});

import { act } from '@testing-library/react';
import { vi } from 'vitest';
import { heardFromServer } from '../../src/utils/connection.ts';
import { ask, resetServer, server } from './standIn.ts';

export { happens, person, post, server, talk } from './standIn.ts';

/** Puts the stand-in where the app looks for the server: the app talks to it through fetch, as it does for real. */
export function installServer() {
  window.history.replaceState(null, '', '/'); // the app opens what the address says, and the last test left one
  resetServer();
  heardFromServer(); // or the silence of the last test goes on
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollTo = vi.fn() as never;
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    server.calls.push(`${method} ${url}`);
    if (body !== undefined) server.sent[url] = body;
    if (server.takes) await new Promise((done) => setTimeout(done, server.takes));
    if (server.silent) await silence(init?.signal);
    if (server.captured) return new Response('<html>Welcome to our wifi</html>', { status: 200 });
    if (server.failing) {
      const { status, waitSec } = server.failing;
      const headers = { 'x-bits-app': '1', ...(waitSec && { 'retry-after': String(waitSec) }) };
      return new Response(JSON.stringify({ error: 'It broke' }), { status, headers });
    }
    if (server.offline) throw new TypeError('Failed to fetch');
    if (server.restarting) return new Response('<html>502 Bad Gateway</html>', { status: 502 });
    const { status, body: answer } = server.instead[url.split('?')[0]] ?? ask(method, url, body);
    return new Response(answer === undefined ? 'Cannot find that' : JSON.stringify(answer), {
      status,
      headers: { 'x-bits-app': '1' },
    });
  });
}

/** Nothing comes back until the app itself gives up. */
const silence = (signal?: AbortSignal | null) =>
  new Promise<never>((_, reject) =>
    signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
  );

export const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

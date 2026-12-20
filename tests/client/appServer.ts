import { act } from '@testing-library/react';
import { vi } from 'vitest';
import { ask, loseAnswer, resetServer, server } from './standIn.ts';

export { deleteComment, happens, person, post, server, talk } from './standIn.ts';

/** Puts the stand-in where the app looks for the server: the app talks to it through fetch, as it does for real. */
export function installServer() {
  window.history.replaceState(null, '', '/'); // the app opens what the address says, and the last test left one
  resetServer();
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollTo = vi.fn() as never;
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : (init?.body ?? undefined);
    server.calls.push(`${method} ${url}`);
    if (body !== undefined) server.sent[url] = body;
    if (server.offline) throw new TypeError('Failed to fetch');
    if (server.restarting) return new Response('<html>502 Bad Gateway</html>', { status: 502 });
    const way = server.onTheWay?.(`${method} ${url}`);
    await way?.there;
    const asked = way?.back && losses.has(way.back) ? loseAnswer : ask; // a cookie is lost with its answer
    const { status, body: answer } =
      server.instead[url.split('?')[0]] ?? asked(method, url, body, new Headers(init?.headers));
    await way?.back;
    return new Response(answer === undefined ? 'Cannot find that' : JSON.stringify(answer), {
      status,
      headers: { 'x-bits-app': '1' },
    });
  });
}

/** For `server.onTheWay`: a request or an answer that is lost, or takes its time. */
export const lost = () => {
  const loss = Promise.reject(new TypeError('Failed to fetch'));
  losses.add(loss);
  return loss;
};
const losses = new WeakSet<Promise<unknown>>();
export const after = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

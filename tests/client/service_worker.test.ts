import fs from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

/** Runs the real public/sw.js with a stand-in for the browser around it. */
function worker(fetchImpl: () => Promise<Response>) {
  const on: Record<string, (event: unknown) => void> = {};
  const self = { addEventListener: (name: string, fn: (event: unknown) => void) => (on[name] = fn), location: { origin: 'https://x' } };
  vm.runInNewContext(fs.readFileSync('public/sw.js', 'utf8'), { self, fetch: fetchImpl, Response, URL });
  return (request: { mode: string; method: string }) => {
    let answer: Promise<Response> | undefined;
    on.fetch?.({ request, respondWith: (r: Promise<Response>) => (answer = r) });
    return answer;
  };
}

describe('opening the installed app without a connection', () => {
  it('shows a page of its own that can try again', async () => {
    const open = worker(vi.fn().mockRejectedValue(new TypeError('offline')));
    const page = await open({ mode: 'navigate', method: 'GET' });
    expect(page?.headers.get('content-type')).toMatch(/text\/html/);
    const html = await page!.text();
    expect(html).toMatch(/No connection/);
    expect(html).toMatch(/Try again/);
  });

  it('hands over the live page untouched, and stays out of every other request', async () => {
    const live = new Response('live');
    const open = worker(vi.fn().mockResolvedValue(live));
    expect(await open({ mode: 'navigate', method: 'GET' })).toBe(live);
    expect(open({ mode: 'cors', method: 'GET' })).toBeUndefined();
    expect(open({ mode: 'same-origin', method: 'POST' })).toBeUndefined();
  });
});

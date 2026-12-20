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

describe('tapping a notification', () => {
  interface FakeWindow {
    url: string;
    focused?: boolean;
    visibilityState?: string;
    /** Whether the app in there says it heard us */
    answers?: boolean;
    focus: ReturnType<typeof vi.fn>;
    navigate: ReturnType<typeof vi.fn>;
    heard: unknown[];
    postMessage: (message: unknown, transfer: MessagePort[]) => void;
  }
  const appWindow = (over: Partial<FakeWindow> = {}): FakeWindow => {
    const win: FakeWindow = {
      url: 'https://x/',
      answers: true,
      focus: vi.fn(async () => win),
      navigate: vi.fn(),
      heard: [],
      postMessage: (message, [port]) => {
        win.heard.push(message);
        if (win.answers) port.postMessage('ok');
      },
      ...over,
    };
    return win;
  };

  /** Shows a push and taps it, and says which windows were opened. */
  async function tapOn(push: Record<string, unknown>, windows: FakeWindow[]) {
    const on: Record<string, (event: unknown) => void> = {};
    const opened: string[] = [];
    let shown: { data: unknown; tag: string } | undefined;
    const self = {
      addEventListener: (name: string, fn: (event: unknown) => void) => (on[name] = fn),
      location: { origin: 'https://x' },
      registration: { showNotification: async (_title: string, options: typeof shown) => void (shown = options) },
      clients: { matchAll: async () => windows, openWindow: async (url: string) => void opened.push(url) },
    };
    vm.runInNewContext(fs.readFileSync('public/sw.js', 'utf8'), {
      self, Response, URL, MessageChannel, setTimeout, clearTimeout,
    });
    const run = async (name: string, event: Record<string, unknown>) => {
      const work: Promise<unknown>[] = [];
      on[name]({ ...event, waitUntil: (p: Promise<unknown>) => work.push(p) });
      await Promise.all(work);
    };
    await run('push', { data: { json: () => push } });
    const close = vi.fn();
    await run('notificationclick', { notification: { data: shown!.data, close } });
    expect(close).toHaveBeenCalled();
    return opened;
  }
  const COMMENT = { title: 'bits', body: 'Maya commented', url: '/post/p1?comment=c2', account: 'me1' };

  it('tells the open app what to show and whose it is, and never reloads it', async () => {
    const win = appWindow({ focused: true });
    expect(await tapOn(COMMENT, [win])).toEqual([]);
    expect(win.focus).toHaveBeenCalled();
    expect(win.navigate).not.toHaveBeenCalled();
    expect(win.heard).toEqual([{ type: 'bits:open', path: '/post/p1?comment=c2', account: 'me1' }]);
  });

  it('brings an app in the background to the front, also one that is already at that address', async () => {
    const win = appWindow({ url: 'https://x/post/p1?comment=c2', visibilityState: 'hidden' });
    expect(await tapOn(COMMENT, [win])).toEqual([]);
    expect(win.focus).toHaveBeenCalled();
    expect(win.heard).toHaveLength(1);
  });

  it('chooses the window somebody is looking at, and never one of another site', async () => {
    const other = appWindow({ url: 'https://elsewhere/', focused: true });
    const hidden = appWindow({ visibilityState: 'hidden' });
    const seen = appWindow({ visibilityState: 'visible' });
    await tapOn(COMMENT, [other, hidden, seen]);
    expect([other, hidden, seen].map((w) => w.heard.length)).toEqual([0, 0, 1]);
  });

  it('opens the app at the right place when it is closed', async () => {
    expect(await tapOn(COMMENT, [])).toEqual(['https://x/post/p1?comment=c2&for=me1']);
    expect(await tapOn({ ...COMMENT, url: '/prompt', account: undefined }, [])).toEqual(['https://x/prompt']);
  });

  it('opens it anew when the open window does not answer, or cannot come to the front', async () => {
    vi.useFakeTimers();
    try {
      const deaf = tapOn(COMMENT, [appWindow({ answers: false })]);
      await vi.advanceTimersByTimeAsync(5000);
      expect(await deaf).toEqual(['https://x/post/p1?comment=c2&for=me1']);
      const stuck = tapOn(COMMENT, [appWindow({ focus: vi.fn(() => new Promise(() => {})), answers: false })]);
      await vi.advanceTimersByTimeAsync(5000);
      expect(await stuck).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('still tells the app when the browser refuses to bring it to the front', async () => {
    const win = appWindow({ focus: vi.fn(() => Promise.reject(new Error('not allowed'))) });
    expect(await tapOn(COMMENT, [win])).toEqual([]);
    expect(win.heard).toHaveLength(1);
  });

  it.each(['https://evil.example/x', '//evil.example', '/\\evil.example', 'javascript:alert(1)', 42])(
    'opens only the feed for an address like %s',
    async (url) => {
      expect(await tapOn({ ...COMMENT, url, account: 'x&y=//evil' }, [])).toEqual(['https://x/']);
      const win = appWindow();
      await tapOn({ ...COMMENT, url }, [win]);
      expect(win.heard).toEqual([{ type: 'bits:open', path: '/', account: 'me1' }]);
    }
  );
});

describe('a notification that came without words', () => {
  it('claims nothing about time', () => {
    const on: Record<string, (event: unknown) => void> = {};
    const showNotification = vi.fn();
    const self = { addEventListener: (name: string, fn: (event: unknown) => void) => (on[name] = fn), registration: { showNotification }, location: { origin: 'https://x' } };
    vm.runInNewContext(fs.readFileSync('public/sw.js', 'utf8'), { self, URL });
    on.push({ data: null, waitUntil: () => {} });
    expect(showNotification).toHaveBeenCalledWith('bits', expect.objectContaining({ body: 'There is something new in bits.' }));
  });
});

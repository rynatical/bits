// Bits Service Worker (GC Hub pattern: zero fetch caching, immediate activation, Web Push + notificationclick)

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

// Opening the app without a connection. Nothing is cached: the page itself always comes from the server.
const NO_CONNECTION_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>bits</title>
<style>
:root{color-scheme:light dark;--bg:#f4f4f6;--ink:#141413;--soft:#5b616d}
@media (prefers-color-scheme:dark){:root{--bg:#000;--ink:#fff;--soft:#a5a8b0}}
body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;
background:var(--bg);color:var(--ink);font:16px/1.45 -apple-system,system-ui,sans-serif;text-align:center}
h1{font-size:21px;margin:0}p{margin:0;max-width:270px;color:var(--soft)}
button{margin-top:14px;height:46px;padding:0 24px;border:0;border-radius:23px;background:var(--ink);color:var(--bg);font:inherit;font-weight:600}
</style></head><body><h1>No connection</h1><p>bits can't be reached. Check your internet and try again.</p>
<button onclick="location.reload()">Try again</button>
<script>addEventListener('online',()=>location.reload())</script></body></html>`;

self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return;
  event.respondWith(
    fetch(event.request).catch(
      () => new Response(NO_CONNECTION_PAGE, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
    )
  );
});

function sanitizeRelativeUrl(raw) {
  if (typeof raw !== 'string') return '/';
  if (/[\x00-\x1f\x7f]/.test(raw)) return '/';
  const trimmed = raw.trim();
  if (/^\/(?![/\\])/.test(trimmed)) return trimmed.slice(0, 200);
  return '/';
}

self.addEventListener('push', (event) => {
  let data = {
    title: 'bits',
    body: 'Time to share a bit of yourself. 10 minutes left.',
    tag: 'bits-general',
    url: '/',
    urgent: false,
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        data = {
          title: typeof parsed.title === 'string' && parsed.title ? parsed.title : data.title,
          body: typeof parsed.body === 'string' && parsed.body ? parsed.body : data.body,
          tag: typeof parsed.tag === 'string' && parsed.tag ? parsed.tag : data.tag,
          url: sanitizeRelativeUrl(parsed.url),
          account: parsed.account,
          urgent: parsed.urgent === true,
        };
      }
    } catch {
      try {
        const text = event.data.text();
        if (text) data.body = text;
      } catch {
        // keep defaults
      }
    }
  }

  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      tag: data.tag,
      renotify: true,
      requireInteraction: data.urgent,
      icon: '/icons/app-192.png',
      badge: '/icons/badge-96.png',
      data: { url: data.url, account: data.account },
    })
  );
});

// How long the open app has to say that it heard us. Another window is opened after that.
const ANSWER_MS = 2500;

/** Brings an open window to the front and lets the app in it show the address by itself, without a reload. */
function showInWindow(client, message) {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    const done = (heard) => {
      clearTimeout(timer);
      port1.close();
      resolve(heard);
    };
    const timer = setTimeout(() => done(false), ANSWER_MS);
    port1.onmessage = () => done(true);
    const send = () => client.postMessage(message, [port2]);
    client.focus().then(send, send);
  });
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const path = sanitizeRelativeUrl(data.url);
  const account = /^\w+$/.test(data.account) ? data.account : undefined;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (all) => {
      const windows = all.filter((c) => c.url.startsWith(`${self.location.origin}/`));
      const open = windows.find((c) => c.focused) || windows.find((c) => c.visibilityState === 'visible') || windows[0];
      if (open && (await showInWindow(open, { type: 'bits:open', path, account }))) return;
      const address = new URL(path, self.location.origin);
      if (account && path !== '/') address.searchParams.set('for', account);
      await self.clients.openWindow(address.href);
    })
  );
});

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const oldSub = event.oldSubscription;
        let newSub = event.newSubscription;
        if (!newSub && oldSub && oldSub.options) {
          newSub = await self.registration.pushManager.subscribe(oldSub.options);
        }
        if (newSub) {
          const json = newSub.toJSON();
          await fetch('/api/push/subscribe', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', 'X-Bits-Client': '1' },
            body: JSON.stringify({
              endpoint: newSub.endpoint,
              keys: json.keys,
            }),
          });
        }
        if (oldSub && oldSub.endpoint && (!newSub || oldSub.endpoint !== newSub.endpoint)) {
          await fetch('/api/push/unsubscribe', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', 'X-Bits-Client': '1' },
            body: JSON.stringify({ endpoint: oldSub.endpoint }),
          });
        }
      } catch {
        // Non-fatal; next foreground open reconciles subscription state
      }
    })()
  );
});

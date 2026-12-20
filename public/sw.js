// Bits Service Worker (GC Hub pattern: zero fetch caching, immediate activation, Web Push + notificationclick)

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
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
    body: 'Time to share a bit of yourself — 10 minutes left',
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
      data: { url: data.url },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const safePath = sanitizeRelativeUrl(event.notification?.data?.url);
  const targetUrl = new URL(safePath, self.location.origin).href;

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then(async (windowClients) => {
        const sameOrigin = windowClients.filter((c) => {
          try {
            return new URL(c.url).origin === self.location.origin;
          } catch {
            return false;
          }
        });

        const exact = sameOrigin.find((c) => c.url === targetUrl);
        if (exact) return exact.focus();

        const preferred = sameOrigin.find((c) => c.focused) || sameOrigin[0];
        if (preferred) {
          try {
            const navigated = await preferred.navigate(targetUrl);
            return (navigated || preferred).focus();
          } catch {
            return self.clients.openWindow(targetUrl);
          }
        }
        return self.clients.openWindow(targetUrl);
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

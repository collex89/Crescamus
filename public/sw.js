// Two jobs:
// 1. Give the browser a ServiceWorkerRegistration to call showNotification()
//    on -- mobile browsers (Chrome/Android in particular) reject the direct
//    `new Notification()` constructor outside a service worker context, so
//    prayer reminders need this to fire on phones at all.
// 2. Basic offline support: same-origin static assets (the JS/CSS bundle,
//    icons, audio, lazily-loaded Bible chapter JSON, etc.) are cached as
//    they're fetched, so a repeat visit -- including fully offline -- can
//    still load the app shell and anything already read. This is a runtime
//    cache, not a build-time precache: nothing is fetched up front, it just
//    remembers what actually got used, which matches how the app already
//    lazy-loads Bible chapters rather than shipping the whole Bible at once.

const CACHE_NAME = 'crescamus-v1';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    Promise.all([
      self.clients.claim(),
      caches.keys().then((names) =>
        Promise.all(
          names
            .filter((name) => name !== CACHE_NAME && name !== IMAGE_CACHE)
            .map((name) => caches.delete(name))
        )
      ),
    ])
  );
});

// Profile photos and post images live in Supabase Storage. Kept here so an
// offline launch shows the same faces and pictures as last time instead of
// broken images. Cache-first (a stored file never changes under the same
// URL), capped so it can't grow without limit.
const IMAGE_CACHE = 'crescamus-images-v1';
const IMAGE_CACHE_MAX_ENTRIES = 300;
const STORAGE_IMAGE_PREFIX = 'https://dvhiurxvasyytoogixhr.supabase.co/storage/v1/object/public/';

async function trimImageCache(cache) {
  const keys = await cache.keys();
  // cache.keys() returns insertion order, so the oldest go first.
  for (let i = 0; i < keys.length - IMAGE_CACHE_MAX_ENTRIES; i++) await cache.delete(keys[i]);
}

async function cachedStorageImage(request) {
  const cache = await caches.open(IMAGE_CACHE);
  const cached = await cache.match(request.url);
  if (cached) return cached;
  // Re-requested in cors mode: an <img> request is no-cors, and caching its
  // opaque response would count ~7MB against storage quota per image in
  // Chrome. Supabase Storage sends Access-Control-Allow-Origin: *, so the
  // cors response is real, small, and still fine to hand back to an <img>.
  const response = await fetch(request.url, { mode: 'cors', credentials: 'omit' });
  if (response.ok) {
    await cache.put(request.url, response.clone());
    trimImageCache(cache);
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  // Audio streams in byte ranges (206 responses), which the Cache API
  // can't store -- intercepting them only added a hop and a failed cache
  // write on every chunk. The browser's own HTTP cache handles media.
  if (request.destination === 'audio' || request.destination === 'video' || request.headers.has('range')) return;

  if (request.url.startsWith(STORAGE_IMAGE_PREFIX) && request.destination === 'image') {
    event.respondWith(cachedStorageImage(request).catch(() => fetch(request)));
    return;
  }

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // leave Supabase/API/font calls alone

  if (request.mode === 'navigate') {
    // Network-first for the page itself -- always prefer the live app over
    // a stale cached shell, but don't leave someone stranded if they're
    // offline.
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request);
          // clone() has to happen in this same tick, before the response
          // body can be read by anything else -- a Response body can only
          // be consumed once, so cloning it after any await risks losing
          // the race against the browser already reading the original to
          // satisfy the page's own fetch.
          const responseClone = response.clone();
          event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(request, responseClone)));
          return response;
        } catch {
          const cached = await caches.match(request);
          return cached || caches.match('/');
        }
      })()
    );
    return;
  }

  // Stale-while-revalidate for everything else same-origin: answer from
  // cache instantly if we have it, and refresh the cache in the background
  // so the next visit gets whatever changed.
  event.respondWith(
    (async () => {
      const cached = await caches.match(request);
      const network = fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const responseClone = response.clone();
            event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(request, responseClone)));
          }
          return response;
        })
        .catch(() => cached);
      return cached || network;
    })()
  );
});

// Prayer reminders re-alert a minute and two minutes after the first push
// (see send-reminder-pushes) until the user responds. Tapping or swiping
// the notification away counts as a response: this tells the server, so
// the remaining re-alerts for that reminder are skipped. text/plain +
// no-cors keeps it a "simple" request with no CORS preflight -- we only
// need it to arrive, never to read the reply.
const ACK_URL = 'https://dvhiurxvasyytoogixhr.supabase.co/functions/v1/ack-reminder';

async function ackReminder(notification) {
  const tag = notification.data && notification.data.ackTag;
  if (!tag) return;
  try {
    const subscription = await self.registration.pushManager.getSubscription();
    if (!subscription) return;
    await fetch(ACK_URL, {
      method: 'POST',
      mode: 'no-cors',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ endpoint: subscription.endpoint, tag }),
    });
  } catch {
    // Offline or blocked -- worst case the user gets the remaining re-alerts.
  }
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  // Call invites carry the call's /call/<code> address. An open app is told
  // to open the call itself (see CallHost); otherwise the address opens the
  // app straight into the call.
  const url = event.notification.data && event.notification.data.url;
  event.waitUntil(
    Promise.all([
      ackReminder(event.notification),
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
        for (const client of clientList) {
          if ('focus' in client) {
            if (url) client.postMessage({ type: 'open-call', url });
            return client.focus();
          }
        }
        if (self.clients.openWindow) return self.clients.openWindow(url || '/');
      }),
    ])
  );
});

self.addEventListener('notificationclose', (event) => {
  event.waitUntil(ackReminder(event.notification));
});

// Buzz-pause pattern for prayer reminders, ~10s. Honored where the platform
// lets a web notification set its own vibration; elsewhere the phone's
// normal notification buzz applies, and the re-alerts carry the urgency.
const ALARM_VIBRATION = Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? 700 : 300));

// Background push delivery (see supabase/functions/send-reminder-pushes).
// Every push is shown, even with the app open: phones keep a minimised app
// listed as open for hours, and browsers penalise (Safari: cancel) a
// registration whose pushes arrive without showing anything. The in-app
// scheduler leaves the notification to this handler and only adds its bell.
self.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      let payload = { title: 'Crescamus', body: 'Time for prayer.' };
      try {
        if (event.data) payload = event.data.json();
      } catch {
        // Non-JSON push payload -- fall back to the default above.
      }

      const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });

      // "X is calling you": show it unless Crescamus is on screen right now
      // (an app left open in the background still needs to hear the call).
      if (payload.call) {
        if (clientList.some((c) => c.visibilityState === 'visible')) return;
        await self.registration.showNotification(payload.title, {
          body: payload.body,
          icon: '/icons/icon-192.png',
          badge: '/icons/icon-192.png',
          tag: payload.tag,
          renotify: true,
          requireInteraction: true,
          vibrate: ALARM_VIBRATION,
          data: { url: payload.url },
        });
        return;
      }

      const options = {
        body: payload.body,
        icon: '/icons/icon-192.png',
        badge: '/icons/icon-192.png',
      };
      // Reminders carry a per-reminder-per-day tag: each re-alert replaces
      // the previous notification instead of stacking, and renotify makes
      // the replacement buzz and sound again rather than updating silently.
      // With the app on screen its own bell is already ringing, so there the
      // re-alerts just update quietly.
      if (payload.tag) {
        options.tag = payload.tag;
        options.renotify = !clientList.some((c) => c.visibilityState === 'visible');
        options.data = { ackTag: payload.tag };
      }
      if (payload.alarm) {
        options.vibrate = ALARM_VIBRATION;
        options.requireInteraction = true;
      }

      await self.registration.showNotification(payload.title, options);
    })()
  );
});

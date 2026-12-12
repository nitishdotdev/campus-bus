/* global self, caches */
const offlineUrl = '/offline.html';
const offlineLogo = '/brand/campusbus-logo.svg';
const cacheName = 'campusbus-offline-v2';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll([offlineUrl, offlineLogo])));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(
    keys.filter((key) => key.startsWith('campusbus-offline-') && key !== cacheName).map((key) => caches.delete(key))
  )));
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (event.request.method === 'GET' && url.pathname === offlineLogo) {
    event.respondWith(caches.match(event.request).then((cached) => cached ?? fetch(event.request)));
    return;
  }
  if (event.request.mode !== 'navigate' || url.pathname.startsWith('/api/')) return;
  event.respondWith(fetch(event.request).catch(async () => (await caches.match(offlineUrl)) ?? Response.error()));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
    const student = windows.find((client) => new URL(client.url).pathname.startsWith('/student'));
    return student ? student.focus() : self.clients.openWindow('/student');
  }));
});

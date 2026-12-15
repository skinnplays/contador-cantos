// Busca sempre a versão mais nova na internet. Sem sinal (ou se demorar mais de 4 s),
// usa a cópia guardada, assim o app funciona offline e as atualizações chegam na hora.
const CACHE = 'contador-cantos-v85';
const ASSETS = [
  './', 'index.html', 'styles.css', 'app.js', 'logic.js', 'offers.js', 'share.js', 'tour.js', 'install-art.js', 'history.js', 'nuvem.js', 'resultado.js', 'count.js', 'camera.js', 'cobranca.js', 'videos-salvos.js', 'vendor/mediabunny.js', 'anton-latin.woff2', 'manifest.webmanifest',
  'selo-96.png', 'selo-180.png', 'selo-192.png', 'selo-512.png', 'selo-maskable-512.png', 'anuncio-almeidas.png',
];
const TIMEOUT_MS = 4000;

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(ASSETS.map((a) => new Request(a, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

function fetchFresh(req) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS);
    fetch(new Request(req.url, { cache: 'no-cache' })).then(
      (res) => { clearTimeout(timer); resolve(res); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetchFresh(req);
      // Endereço mudou (ex.: troca de domínio): manda a página para o novo endereço.
      // Entregar a resposta redirecionada direto faz o iPhone não abrir o app.
      if (res.redirected) {
        return req.mode === 'navigate' ? Response.redirect(res.url, 302) : res;
      }
      if (res.ok) cache.put(req, res.clone());
      return res;
    } catch {
      const cached = await cache.match(req, { ignoreSearch: true })
        || (req.mode === 'navigate' ? await cache.match('index.html') : undefined);
      return cached || Response.error();
    }
  })());
});

// Vídeos da parcial guardados para liberar depois: quando a internet volta (Android),
// avisa que há vídeos esperando o Pix. O app registra este aviso ao guardar sem internet.
function contarVideosPendentes() {
  return new Promise((resolve) => {
    const r = indexedDB.open('contador-strike-videos', 1);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('videos')) r.result.createObjectStore('videos', { keyPath: 'id' }); };
    r.onerror = () => resolve(0);
    r.onsuccess = () => {
      const db = r.result;
      try {
        const g = db.transaction('videos').objectStore('videos').getAll();
        g.onsuccess = () => { db.close(); resolve(g.result.filter((v) => !v.pago).length); };
        g.onerror = () => { db.close(); resolve(0); };
      } catch { db.close(); resolve(0); }
    };
  });
}

self.addEventListener('sync', (e) => {
  if (e.tag !== 'videos-pendentes') return;
  e.waitUntil((async () => {
    const n = await contarVideosPendentes();
    if (!n || self.Notification?.permission !== 'granted') return;
    await self.registration.showNotification('Vídeos da roda esperando', {
      body: n === 1 ? 'Você tem 1 vídeo da parcial para liberar. Toque para abrir.' : `Você tem ${n} vídeos da parcial para liberar. Toque para abrir.`,
      icon: 'selo-192.png',
      tag: 'videos-pendentes',
      data: { url: './?videos=1' },
    });
  })());
});

self.addEventListener('notificationclick', (e) => {
  if (e.notification.tag !== 'videos-pendentes') return;
  e.notification.close();
  e.waitUntil(self.clients.openWindow(e.notification.data?.url || './?videos=1'));
});

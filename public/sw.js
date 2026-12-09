// Service worker du relevé de terrain (portée : /terrain). La page du terrain
// et ses fichiers statiques sont gardés pour s'ouvrir sans réseau ; les
// données, elles, vivent chiffrées dans IndexedDB, jamais dans ce cache.
// Les API ne sont jamais mises en cache.

const CACHE = "siri-terrain-v1";
const PAGE = "/terrain";
const STATIQUES = ["/_next/static/", "/polices/", "/motifs/", "/icones/"];
const MAX_STATIQUES = 400;

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (e) => {
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k.startsWith("siri-terrain-") && k !== CACHE) await caches.delete(k);
      await self.clients.claim();
    })(),
  );
});

const statique = (u) => u.origin === self.location.origin && (STATIQUES.some((p) => u.pathname.startsWith(p)) || u.pathname === "/manifest.webmanifest");

async function garder(requete, reponse) {
  if (!reponse.ok || reponse.type !== "basic") return;
  const c = await caches.open(CACHE);
  await c.put(requete, reponse);
  const cles = await c.keys();
  if (cles.length > MAX_STATIQUES) for (const k of cles.slice(0, cles.length - MAX_STATIQUES)) if (new URL(k.url).pathname !== PAGE) await c.delete(k);
}

self.addEventListener("fetch", (e) => {
  const r = e.request;
  if (r.method !== "GET") return;
  const u = new URL(r.url);
  if (u.origin !== self.location.origin || u.pathname.startsWith("/api/")) return;
  if (r.mode === "navigate" && u.pathname === PAGE) {
    // Réseau d'abord : la page à jour. Sans réseau, ou session expirée (renvoi
    // vers la connexion), la dernière page gardée : elle ne porte aucune
    // donnée (le relevé est chiffré dans IndexedDB) et invite à se reconnecter.
    const gardee = async (rep) =>
      (await caches.match(PAGE)) ?? rep ?? new Response("SIRI hors connexion : ouvrez une première fois cette page avec le réseau.", { status: 503, headers: { "content-type": "text/plain; charset=utf-8" } });
    e.respondWith(
      fetch(r)
        .then((rep) => {
          if (rep.ok && !rep.redirected && rep.type === "basic") {
            e.waitUntil(garder(new Request(PAGE), rep.clone()));
            return rep;
          }
          return gardee(rep);
        })
        .catch(() => gardee(null)),
    );
    return;
  }
  if (statique(u)) {
    // Fichiers versionnés : le cache d'abord.
    e.respondWith(
      caches.match(r).then(
        (hit) =>
          hit ??
          fetch(r).then((rep) => {
            e.waitUntil(garder(r, rep.clone()));
            return rep;
          }),
      ),
    );
  }
});

// La page signale les fichiers qu'elle a chargés avant que ce service worker
// ne la contrôle (premier passage) : on les garde aussi, avec la page
// elle-même, pour qu'elle s'ouvre sans réseau dès la visite suivante.
self.addEventListener("message", (e) => {
  const d = e.data;
  if (!d || d.type !== "garder" || !Array.isArray(d.urls)) return;
  e.waitUntil(
    (async () => {
      try {
        const rep = await fetch(PAGE, { credentials: "same-origin" });
        if (!rep.redirected) await garder(new Request(PAGE), rep);
      } catch {}
      for (const brut of d.urls.slice(0, 200)) {
        try {
          const u = new URL(brut, self.location.origin);
          if (!statique(u) || (await caches.match(u.href))) continue;
          const rep = await fetch(u.href);
          await garder(new Request(u.href), rep);
        } catch {}
      }
    })(),
  );
});

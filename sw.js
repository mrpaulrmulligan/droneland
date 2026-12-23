// Droneland offline cache.
// Pages: the saved copy opens at once, so a weak signal never holds the app up. The worker then checks for a newer
// version in the background, saves it for next time and tells the open page, which offers "Updated. Tap Reload".
// Fonts, icons and the manifest: saved copy first. Nothing else is fetched, and nothing personal is cached.
const CACHE = "droneland-v2";
const ROOT = new URL("./", self.location).href;
const at = file => new URL(file, ROOT).href;
const SHELL = [ROOT, at("manifest.webmanifest"), at("icon-192.png"), at("icon-180.png")];

// Save the page's fonts (Latin subsets only), so the offline copy looks the same. A nicety: on a weak signal it is
// given a few seconds, then skipped, and the fetch handler below saves each font the first time the page asks for it.
async function saveFonts(c) {
  try {
    const html = await (await c.match(ROOT)).text();
    const css = (html.match(/href="(https:\/\/fonts\.googleapis\.com\/css2[^"]+)"/) || [])[1];
    if (!css) return;
    const href = css.replace(/&amp;/g, "&"), res = await fetch(href, { mode: "cors" });
    if (!res.ok) return;
    const text = await res.clone().text();
    await c.put(href, res);
    const urls = [...text.matchAll(/\/\* latin \*\/\s*@font-face\s*{[^}]*?url\((https:[^)]+)\)/g)].map(m => m[1]);
    await Promise.all(urls.map(u => fetch(u, { mode: "cors" }).then(r => r.ok && c.put(u, r)).catch(() => {})));
  } catch (err) { /* fonts fall back to system fonts offline */ }
}

self.addEventListener("install", e => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    // "reload" skips the browser's own HTTP cache, so a new release is never saved from a stale copy
    await c.addAll(SHELL.map(u => new Request(u, { cache: "reload" })));
    await Promise.race([saveFonts(c), new Promise(done => setTimeout(done, 6000))]);
    self.skipWaiting();
  })());
});

self.addEventListener("activate", e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

// Open the saved copy straight away. With nothing saved yet (first visit, or the phone cleared it), go to the network.
async function openPage(e, r) {
  const c = await caches.open(CACHE);
  const saved = await c.match(ROOT);
  if (!saved) {
    try {
      const res = await fetch(r);
      if (res.ok && !res.redirected) c.put(ROOT, res.clone());
      return res;
    } catch (err) { return Response.error(); }
  }
  try { e.waitUntil(checkForUpdate(c)); } catch (err) { /* the check is optional */ }
  return saved;
}

// Ask the server for the page again (a quick "not changed" answer when nothing is new). If it differs from the saved
// copy, save it and tell every open window so it can offer a reload. No signal just keeps the saved copy.
async function checkForUpdate(c) {
  try {
    const res = await fetch(ROOT, { cache: "no-cache" });
    if (!res.ok || res.redirected) return;
    const was = await (await c.match(ROOT)).text();
    const now = await res.clone().text();
    if (was === now) return;
    await c.put(ROOT, res);
    for (const w of await self.clients.matchAll({ type: "window" })) w.postMessage({ type: "dl-updated" });
  } catch (err) { /* offline: keep the saved copy */ }
}

self.addEventListener("fetch", e => {
  const r = e.request;
  if (r.method !== "GET") return;
  const u = new URL(r.url);
  if (r.mode === "navigate") { e.respondWith(openPage(e, r)); return; }
  const font = u.host === "fonts.googleapis.com" || u.host === "fonts.gstatic.com";
  if (!font && u.origin !== self.location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const hit = await c.match(r, { ignoreSearch: !font, ignoreVary: font });
    if (hit && font) return hit;          // fonts do not change under the same address: no network needed at all
    // A page's own request for the font sheet is "no-cors", which gives an answer that cannot be checked or saved.
    // Asking again with CORS (Google Fonts allows it) gives one that can, and it still answers the page's request.
    const net = fetch(font ? new Request(r.url, { mode: "cors" }) : r).then(res => { if (res.ok) c.put(r, res.clone()); return res; }).catch(() => null);
    if (hit) { try { e.waitUntil(net); } catch (err) {} return hit; }     // icons and manifest refresh in the background
    return (await net) || Response.error();
  })());
});

// Keeps a copy of the demo's files on the phone, so it opens without internet
// after the first visit. Change the number after an update to refresh the copy.
const NAME = "tikatrack-v3";
const FILES = ["./", "index.html", "style.css", "app.js", "face-api.js", "manifest.webmanifest", "icon-192.png", "icon-512.png",
  "models/tiny_face_detector_model-weights_manifest.json", "models/tiny_face_detector_model.bin",
  "models/face_landmark_68_model-weights_manifest.json", "models/face_landmark_68_model.bin",
  "models/face_recognition_model-weights_manifest.json", "models/face_recognition_model.bin",
  "fonts/hind-siliguri-latin-500-normal.woff2", "fonts/hind-siliguri-latin-700-normal.woff2",
  "fonts/hind-siliguri-bengali-500-normal.woff2", "fonts/hind-siliguri-bengali-700-normal.woff2"];
self.addEventListener("install", (e) => { self.skipWaiting(); e.waitUntil(caches.open(NAME).then((c) => c.addAll(FILES))); });
self.addEventListener("activate", (e) => e.waitUntil(caches.keys()
  .then((all) => Promise.all(all.filter((k) => k.startsWith("tikatrack-") && k !== NAME).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
// Internet first, so updates show; the saved copy when there is no internet.
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request).catch(() => caches.match(e.request, { ignoreSearch: true })));
});

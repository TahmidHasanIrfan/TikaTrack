/* TikaTrack demo
   What it does: a parent's face is turned into a list of 128 numbers (a "face
   pattern") on the phone. Later, a new scan is turned into 128 numbers too, and
   the two lists are compared. A small distance means "probably the same person".
   No photo is saved and nothing is sent over the internet. */

/* ---------- 1. Settings: the easiest things to change ---------- */

// How close two face patterns must be to count as a match.
// Lower = stricter (fewer wrong matches, more misses). Higher = looser.
const MATCH_LIMIT = 0.5;
const VERSION = 3; // shown in Records and in the test log, so results from different versions don't mix

const LOOKS_TO_FIND = 3; // looks taken for each search

// The real-face check: close both eyes, then open them. A photo can't.
// Each eye is compared with how it looked open. 1 = the same picture.
const EYES_CLOSED = 0.88;   // both eyes less alike than this = closed
const EYES_OPEN = 0.92;     // more alike than this = open again
const CLOSED_SECONDS = 0.4; // how long they must stay closed. A quick blink doesn't count.

// Registering also asks for three head positions: front, one side, the other side.
// The turn is measured from the face points. 0 = facing the camera, and
// about 0.15 to 0.42 is a small to medium turn.
const FRONT_LIMIT = 0.1;   // less than this counts as looking straight
const TURN_MIN = 0.15;     // less than this isn't turned enough
const TURN_MAX = 0.42;     // more than this is turned too far to match well
const HOLD_SECONDS = 0.6;  // how long each position must be held

// Routine EPI schedule used by the demo. Ages are in weeks (w) or months (m).
const SCHEDULE = [
  { age: "At birth",  w: 0,  vaccines: ["BCG"] },
  { age: "6 weeks",   w: 6,  vaccines: ["Penta 1", "OPV 1", "PCV 1", "fIPV 1"] },
  { age: "10 weeks",  w: 10, vaccines: ["Penta 2", "OPV 2", "PCV 2"] },
  { age: "14 weeks",  w: 14, vaccines: ["Penta 3", "OPV 3", "PCV 3", "fIPV 2"] },
  { age: "9 months",  m: 9,  vaccines: ["MR 1"] },
  { age: "15 months", m: 15, vaccines: ["MR 2", "TCV (typhoid)"] },
];
const ABOUT_VACCINE = {
  BCG: "tuberculosis", Penta: "five diseases in one shot", OPV: "polio drops",
  PCV: "pneumonia", fIPV: "polio injection", MR: "measles and rubella", TCV: "typhoid",
};

/* ---------- 2. Small helpers ---------- */

const $ = (id) => document.getElementById(id);
const view = $("view");

// Builds a piece of the page: h("button", {onclick: fn}, "Text")
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith("aria") || k === "for") el.setAttribute(k, v);
    else if (v !== undefined) el[k] = v;
  }
  el.append(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false));
  return el;
}
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, "0")).join("");
const pad2 = (n) => String(n).padStart(2, "0");
const toText = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const toDate = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const today = () => toText(new Date());
const nice = (s) => toDate(s).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
function dueDate(dob, step) {
  const d = toDate(dob);
  if (step.m) {
    const day = d.getDate();
    d.setDate(1); d.setMonth(d.getMonth() + step.m);
    d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  } else d.setDate(d.getDate() + step.w * 7);
  return toText(d);
}
function ageText(dob) {
  const days = Math.floor((toDate(today()) - toDate(dob)) / 864e5 + 0.5);
  if (days < 14) return `${days} day${days === 1 ? "" : "s"} old`;
  if (days < 92) return `${Math.floor(days / 7)} weeks old`;
  const a = toDate(dob), b = new Date();
  const m = (b.getFullYear() - a.getFullYear()) * 12 + b.getMonth() - a.getMonth() - (b.getDate() < a.getDate() ? 1 : 0);
  return m < 24 ? `${m} months old` : `${Math.floor(m / 12)} years old`;
}

/* ---------- 3. Storage: one locked (encrypted) file inside this browser ---------- */

let db = { families: [], log: [] };
let storeWorks = true;

const store = {
  open() {
    return new Promise((ok, no) => {
      const r = indexedDB.open("tikatrack-demo", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("kv");
      r.onsuccess = () => ok(r.result);
      r.onerror = () => no(r.error);
    });
  },
  async run(mode, work) {
    const d = await this.open();
    try {
      return await new Promise((ok, no) => {
        const t = d.transaction("kv", mode), q = work(t.objectStore("kv"));
        t.oncomplete = () => ok(q.result);
        t.onerror = t.onabort = () => no(t.error);
      });
    } finally { d.close(); }
  },
  async key() {
    let k = await this.run("readonly", (s) => s.get("key"));
    if (!k) {
      // "false" means the key can be used by this page but never read out of it.
      k = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
      await this.run("readwrite", (s) => s.put(k, "key"));
    }
    return k;
  },
  async load() {
    const box = await this.run("readonly", (s) => s.get("data"));
    if (!box) { await this.key(); return; }
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: box.iv }, await this.key(), box.bytes);
    db = JSON.parse(new TextDecoder().decode(plain));
  },
  async save() {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const bytes = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await this.key(), new TextEncoder().encode(JSON.stringify(db)));
    await this.run("readwrite", (s) => s.put({ iv, bytes }, "data"));
  },
  async wipe() { await this.run("readwrite", (s) => s.clear()); },
};
async function save() {
  try { await store.save(); storeWorks = true; }
  catch (e) { console.error(e); storeWorks = false; }
}

/* ---------- 4. Face matching ---------- */

const face = {
  ready: null, // a promise that finishes when the face models are loaded
  async load() {
    const files = ["tiny_face_detector_model", "face_landmark_68_model", "face_recognition_model"];
    const total = 7.0e6; let got = 0;
    // Count the bytes as they arrive so the bar shows real progress.
    faceapi.env.monkeyPatch({ fetch: async (url, o) => {
      const r = await fetch(url, o);
      if (!r.ok) throw new Error(`${url}: ${r.status}`);
      if (!r.body) return r;
      const parts = [], reader = r.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value); got += value.length;
        $("loadfill").style.width = Math.min(100, (got / total) * 100) + "%";
        $("loadtext").textContent = `Getting the face scanner ready… ${(got / 1e6).toFixed(1)} of 7 MB`;
      }
      return new Response(new Blob(parts), { status: 200 });
    }, createCanvasElement: () => document.createElement("canvas"), createImageElement: () => document.createElement("img") });
    const tf = faceapi.tf;
    if (!(await tf.setBackend("webgl").catch(() => false))) await tf.setBackend("cpu");
    await tf.ready();
    await Promise.all([
      faceapi.nets.tinyFaceDetector.loadFromUri("models"),
      faceapi.nets.faceLandmark68Net.loadFromUri("models"),
      faceapi.nets.faceRecognitionNet.loadFromUri("models"),
    ]);
    // One practice run, so the first real scan isn't slow.
    $("loadtext").textContent = "Warming up the face scanner…";
    await new Promise((r) => setTimeout(r, 30));
    const c = h("canvas", { width: 160, height: 160 }); c.getContext("2d").fillRect(0, 0, 160, 160);
    await faceapi.detectAllFaces(c, face.options()); await faceapi.detectAllFaces(c, face.options(320));
    await faceapi.nets.faceLandmark68Net.detectLandmarks(c);
    await faceapi.nets.faceRecognitionNet.computeFaceDescriptor(c);
  },
  options: (size = 224) => new faceapi.TinyFaceDetectorOptions({ inputSize: size, scoreThreshold: 0.5 }),
  // Size 224 sees close faces best. Size 320 also sees small, far or second faces.
  async detect(video, careful) {
    const near = await faceapi.detectAllFaces(video, face.options()).withFaceLandmarks();
    if (near.length && !careful) return near;
    const far = await faceapi.detectAllFaces(video, face.options(320)).withFaceLandmarks();
    return far.length > near.length ? far : near;
  },
  // Which way the head points, worked out from the eyes and the tip of the nose.
  // turn: the nose moves away from the middle of the eyes when the head turns.
  // tilt: how many degrees the line between the eyes is off level.
  pose(landmarks) {
    const middle = (pts) => ({ x: pts.reduce((n, p) => n + p.x, 0) / pts.length, y: pts.reduce((n, p) => n + p.y, 0) / pts.length });
    const a = middle(landmarks.positions.slice(36, 42)), b = middle(landmarks.positions.slice(42, 48)), nose = landmarks.positions[30];
    const dx = b.x - a.x, dy = b.y - a.y;
    return { turn: ((nose.x - a.x) * dx + (nose.y - a.y) * dy) / (dx * dx + dy * dy) - 0.5, tilt: Math.atan2(dy, dx) * 180 / Math.PI };
  },
  // Distance between two face patterns: 0 = identical, above about 0.6 = different people.
  distance: (a, b) => Math.sqrt(a.reduce((sum, v, i) => sum + (v - b[i]) ** 2, 0)),
  // How far a whole scan is from one saved parent.
  scanDistance(scan, saved) {
    const best = scan.map((s) => Math.min(...saved.map((p) => face.distance(s, p))));
    return best.reduce((a, b) => a + b, 0) / best.length;
  },
  // Every saved parent, closest first. One entry per family.
  search(scan) {
    return db.families.map((f) => {
      const d = f.parents.map((p) => ({ family: f, parent: p, distance: face.scanDistance(scan, p.faces) }));
      return d.sort((a, b) => a.distance - b.distance)[0];
    }).sort((a, b) => a.distance - b.distance);
  },
};

function startLoading() {
  $("loadbar").hidden = false; $("loadbar").className = ""; $("loadtext").textContent = "Getting the face scanner ready…";
  face.ready = face.load().then(() => { $("loadbar").hidden = true; return true; }, (e) => {
    console.error(e);
    $("loadbar").className = "err";
    $("loadtext").replaceChildren("The face scanner didn't load. Check your internet, then ",
      h("button", { onclick: startLoading, style: "display:inline;min-height:44px;padding:4px 14px" }, "Try again"));
    return false;
  });
}

/* ---------- 5. Real-face check: close both eyes, then open them ---------- */

// A photo can't close its eyes, however the camera is moved around it.
// Small grey pictures of each eye are cut out and lined up by the eyes, nose and
// mouth, so moving or tilting the camera changes them very little. Closing the
// eyes changes them a lot. The nose and mouth are compared too: if they also
// change, it was movement or blur and it doesn't count.
// These small pictures stay in memory during the scan. They are never saved.
const eyes = {
  W: 36, H: 20, PAD: 5, // size of one small picture, and how far to look around for the best fit
  canvas: null,
  cut(picture, landmarks) {
    const p = landmarks.positions, { W, H, PAD } = eyes, w = W + 2 * PAD, hh = H + 2 * PAD;
    const middle = (list) => ({ x: list.reduce((n, q) => n + q.x, 0) / list.length, y: list.reduce((n, q) => n + q.y, 0) / list.length });
    const a = middle(p.slice(36, 42)), b = middle(p.slice(42, 48)), m = middle([p[31], p[33], p[35], p[48], p[54]]);
    // Every face is stretched to the same shape: left eye at 0,0, right eye at 64,0, mouth and nose at 32,56.
    const ux = (b.x - a.x) / 64, uy = (b.y - a.y) / 64, vx = (m.x - a.x - 32 * ux) / 56, vy = (m.y - a.y - 32 * uy) / 56;
    const det = ux * vy - uy * vx; if (Math.abs(det) < 1e-4) return null;
    const g = eyes.canvas || (eyes.canvas = h("canvas", { width: w, height: hh }).getContext("2d", { willReadFrequently: true }));
    // shape: how wide the face is for its height. It changes when a flat photo is tilted.
    const shape = Math.hypot(ux, uy) / Math.hypot(vx, vy);
    return { shape, parts: [[0, 0], [64, 0], [32, 52]].map(([cx, cy]) => {
      g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = "#777"; g.fillRect(0, 0, w, hh);
      const A = vy / det, B = -uy / det, C = -vx / det, D = ux / det;
      g.setTransform(A, B, C, D, w / 2 - cx - A * a.x - C * a.y, hh / 2 - cy - B * a.x - D * a.y);
      g.drawImage(picture, 0, 0);
      const d = g.getImageData(0, 0, w, hh).data, grey = new Float32Array(w * hh);
      for (let i = 0; i < grey.length; i++) grey[i] = 0.3 * d[i * 4] + 0.59 * d[i * 4 + 1] + 0.11 * d[i * 4 + 2];
      // Average each dot with its neighbours, so camera grain in dim light matters less.
      const smooth = new Float32Array(w * hh);
      for (let y = 0; y < hh; y++) for (let x = 0; x < w; x++) {
        let sum = 0, n = 0;
        for (let j = Math.max(0, y - 1); j <= Math.min(hh - 1, y + 1); j++) for (let i = Math.max(0, x - 1); i <= Math.min(w - 1, x + 1); i++) { sum += grey[j * w + i]; n++; }
        smooth[y * w + x] = sum / n;
      }
      return smooth;
    }) };
  },
  // How alike two small pictures are, at their best fit. 1 = the same, 0 = nothing in common.
  alike(now, then) {
    const { W, H, PAD } = eyes, w = W + 2 * PAD, n = W * H; let best = -1;
    let st = 0, stt = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const v = then[(y + PAD) * w + x + PAD]; st += v; stt += v * v; }
    for (let sy = 0; sy <= 2 * PAD; sy++) for (let sx = 0; sx <= 2 * PAD; sx++) {
      let s = 0, ss = 0, c = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const v = now[(y + sy) * w + x + sx]; s += v; ss += v * v; c += v * then[(y + PAD) * w + x + PAD]; }
      const r = (n * c - s * st) / Math.sqrt(Math.max(1, (n * ss - s * s) * (n * stt - st * st)));
      if (r > best) best = r;
    }
    return best;
  },
  // Compares one moment with the open-eyed ones.
  // eye: the more alike of the two eyes. rest: nose and mouth. shape: how much the outline changed.
  compare(now, open) {
    const top = (i) => Math.max(...open.map((o) => eyes.alike(now.parts[i], o.parts[i])));
    return { eye: Math.max(top(0), top(1)), rest: top(2), shape: Math.min(...open.map((o) => Math.abs(now.shape / o.shape - 1))) };
  },
};

/* ---------- 6. Camera screen ---------- */

let facing = "user"; // "user" = front camera, "environment" = back camera
let cancelScan = null, sound = null;

// A short beep and buzz, because a person with closed eyes can't read the screen.
function signal() {
  try { navigator.vibrate?.(150); } catch { /* no buzz on this device */ }
  try {
    const tone = sound.createOscillator(), loud = sound.createGain();
    tone.frequency.value = 880; loud.gain.value = 0.2; tone.connect(loud).connect(sound.destination);
    tone.start(); tone.stop(sound.currentTime + 0.18);
  } catch { /* no sound on this device */ }
}

// Opens the camera and collects clear looks at one real face.
// Every scan: look straight, then close both eyes and open them again.
// turns: true  = registering: then also one side and the other side. A step
//                counts only when the measured head position is right and held still.
// Gives back { faces, looks, seconds } or { stopped: true, atEyes } or { error: "words to show" }.
async function scanFace({ title, turns }) {
  const video = $("video"), oval = document.querySelector(".oval"), dots = $("camdots");
  let stream = null, alive = true, turnOn = null, step = "front";
  const say = (t) => { if ($("camhint").textContent !== t) $("camhint").textContent = t; };
  const stopTracks = () => { stream?.getTracks().forEach((t) => t.stop()); stream = null; };
  const openCamera = async () => {
    stopTracks();
    const s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: facing, width: { ideal: 640 }, height: { ideal: 480 } } });
    if (!alive) { s.getTracks().forEach((t) => t.stop()); return; }
    stream = s;
    const real = s.getVideoTracks()[0].getSettings().facingMode || facing;
    video.className = real === "environment" ? "" : "front";
    video.srcObject = s;
    await video.play();
  };
  try { sound ||= new AudioContext(); sound.resume(); } catch { sound = null; }

  $("camtitle").textContent = title;
  const order = turns ? ["front", "eyes", "one side", "the other side"] : ["front", "eyes"];
  const bars = order.map(() => h("i", {}, h("b")));
  dots.replaceChildren(...order.map((name, i) => h("span", {}, bars[i], { front: "Front", eyes: "Eyes", "one side": "One side", "the other side": "Other side" }[name])));
  const fill = (part) => { const bar = bars[order.indexOf(step)]; bar.firstChild.style.width = Math.round(part * 100) + "%"; bar.className = part >= 1 ? "on" : ""; };
  const pointer = $("campointer"), skip = $("camskip");
  $("camturn").hidden = true; skip.hidden = true;
  skip.textContent = turns ? "Can't turn? Save the front only" : "Can't do this? Search by name";
  let skipped = false; skip.onclick = () => { skipped = true; };
  oval.classList.remove("good");
  say("Starting the camera…");
  $("cam").hidden = false;
  cancelScan = () => { alive = false; };
  $("camstop").onclick = () => cancelScan();
  $("camflip").onclick = async () => {
    facing = facing === "user" ? "environment" : "user";
    turnOn = openCamera().catch(() => { facing = facing === "user" ? "environment" : "user"; return openCamera(); }).catch(() => { alive = false; });
  };

  try {
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error(), { name: "NoCamera" });
    await openCamera();
    say("Getting the face scanner ready…");
    if (!(await face.ready)) return { error: "The face scanner didn't load. Check your internet and use Try again at the top." };

    const started = performance.now(); let faces = [], looks = [];
    // One still moment from the camera. Everything in one round looks at this same
    // moment, so a moving camera can't mix up two different pictures.
    const frame = h("canvas"), freeze = frame.getContext("2d");
    const small = h("canvas", { width: 32, height: 32 });
    const light = small.getContext("2d", { willReadFrequently: true });
    const brightness = (x, y, w, hh) => {
      light.drawImage(frame, x, y, w, hh, 0, 0, 32, 32);
      const p = light.getImageData(0, 0, 32, 32).data;
      let sum = 0; for (let i = 0; i < p.length; i += 4) sum += 0.3 * p[i] + 0.59 * p[i + 1] + 0.11 * p[i + 2];
      return sum / 1024;
    };
    let lastTaken = 0, lastSeen = performance.now(), stepStart = started;
    let straight = 0;       // this person's own reading when looking straight
    let firstSide = 0;      // -1 or 1, whichever way they turned first
    let held = null;        // { since, frames, sum, side } while a position is held
    let open = [];          // small pictures of the open eyes, newest last
    let shut = null;        // { since, last, frames } while the eyes are closed
    let wereShut = false, openAgain = 0, changedSince = 0;
    const next = () => { fill(1); step = order[order.indexOf(step) + 1] || "done"; held = null; lastTaken = stepStart = performance.now(); };
    const restart = () => { // back to the first step, with nothing kept
      faces = []; looks = []; open = []; shut = null; wereShut = false; openAgain = 0; held = null; straight = firstSide = 0; step = "front"; stepStart = performance.now();
      bars.forEach((bar) => { bar.className = ""; bar.firstChild.style.width = "0%"; });
    };
    const patternOf = async (one) => Array.from(await faceapi.computeFaceDescriptor((await faceapi.extractFaces(frame, [one.alignedRect]))[0]), (v) => +v.toFixed(5));

    while (alive && step !== "done" && !skipped) {
      if (turnOn) { await turnOn; turnOn = null; restart(); continue; }
      if (video.readyState < 2 || !video.videoWidth) { await new Promise((r) => setTimeout(r, 60)); continue; }
      if (frame.width !== video.videoWidth || frame.height !== video.videoHeight) { frame.width = video.videoWidth; frame.height = video.videoHeight; }
      freeze.drawImage(video, 0, 0);
      const found = await face.detect(frame, step === "front" && !faces.length);
      if (!alive) break;
      const W = frame.width, H = frame.height, now = performance.now();
      const mirrored = video.className === "front" ? -1 : 1; // the front camera is shown like a mirror
      const sideStep = step === "one side" || step === "the other side";
      $("camturn").hidden = !sideStep;
      found.sort((a, b) => b.detection.box.area - a.detection.box.area);
      const best = found[0];
      let hint = "", side = 0;
      if (!best) {
        const b = brightness(0, 0, W, H);
        hint = b < 45 ? "Too dark. Face a window or turn on a light."
          : sideStep ? "Turn back a little. The scanner can't see the face."
          : now - lastSeen > 6000 ? "No face found. Show the whole face, uncovered, with the phone at eye level."
          : "Put the face inside the oval.";
      } else {
        lastSeen = now;
        const { x, y, width, height } = best.detection.box, b = brightness(Math.max(0, x), Math.max(0, y), width, height);
        const second = found[1]?.detection.box.area || 0;
        const { turn, tilt } = face.pose(best.landmarks), moved = turn - straight;
        pointer.style.left = Math.max(3, Math.min(97, 50 + moved * mirrored * 120)) + "%";
        if (second > best.detection.box.area * 0.5) hint = "I see two faces. Only one person, please.";
        else if (height < Math.min(W, H) * 0.3) hint = "Come a little closer.";
        else if (x < -width * 0.1 || y < -height * 0.1 || x + width > W * 1.03 || y + height > H * 1.05) hint = "Move back a little, so the whole face fits.";
        else if (b < 50) hint = "Too dark. Face a window or turn on a light.";
        else if (b > 235) hint = "Too bright. Turn away from the strong light.";
        else if (Math.abs(tilt) > 20) hint = "Keep the head upright, not tilted.";
        else if (!sideStep) { if (Math.abs(turn) > FRONT_LIMIT) hint = "Look straight at the camera."; }
        else {
          side = Math.sign(moved);
          const arrow = -firstSide * mirrored < 0 ? "\u2190 " : "\u2192 ", size = Math.abs(moved);
          const ask = firstSide ? arrow + "Now turn a little to the other side." : "Good. Now turn the head a little to one side.";
          if (firstSide && side === firstSide && size > FRONT_LIMIT) hint = ask;
          else if (size > TURN_MAX) hint = "Too far. Turn back a little.";
          else if (size < TURN_MIN) hint = size > TURN_MIN * 0.55 ? "A little more\u2026" : ask;
        }
      }
      oval.classList.toggle("good", !hint);
      skip.hidden = !(turns ? sideStep && now - stepStart > 6000 : step === "eyes" && now - stepStart > 12000);
      if (hint) {
        say(hint); openAgain = 0; if (shut && now - shut.last > 500) { shut = null; if (!wereShut) fill(0); }
        // The position was lost, so this step starts again from empty.
        if (held) { held = null; if (turns) fill(0); }
      } else if (step === "eyes") {
        const seen = eyes.cut(frame, best.landmarks), { eye, rest, shape } = eyes.compare(seen, open);
        const still = rest > 0.8 && shape < 0.12; // the rest of the face is as before, so any change is in the eyes
        if (still) changedSince = 0; else changedSince ||= now;
        if (still && eye > 0.95) { open.push(seen); if (open.length > 4) open.shift(); }
        if (!wereShut) {
          if (still && eye < EYES_CLOSED) {
            shut ||= { since: now, frames: 0 }; shut.frames++; shut.last = now;
            const part = Math.min(1, (now - shut.since) / 1000 / CLOSED_SECONDS, shut.frames / 3);
            fill(part * 0.5);
            if (part >= 1) { wereShut = true; signal(); }
          } else if (shut && (eye > EYES_OPEN || now - shut.last > 500)) { shut = null; fill(0); } // one blurred moment is forgiven
        } else openAgain = still && eye > EYES_OPEN ? openAgain + 1 : 0;
        say(wereShut ? "Good. Now open your eyes."
          : shut ? "Keep them closed…"
          : now - stepStart < 9000 ? "Close both eyes for one second. Open them when it beeps."
          : "I haven't seen the eyes close. Hold the phone still, find better light, or take off glasses.");
        // The view changed for good (the phone moved, or another face came in), so start again.
        if (changedSince && now - changedSince > 2500) { restart(); changedSince = 0; }
        else if (openAgain >= 2) {
          // The face that opened its eyes must be the face from the first step.
          const again = await patternOf(best);
          if (!alive) break;
          if (face.distance(again, faces[0]) > MATCH_LIMIT + 0.05) restart();
          else next();
        }
      } else {
        say(turns ? "Hold still\u2026" : "Keep looking straight\u2026");
        const { turn } = face.pose(best.landmarks);
        if (!held || held.side !== side) held = { since: now, frames: 0, sum: 0, side };
        held.frames++; held.sum += turn;
        if (step === "front") { open.push(eyes.cut(frame, best.landmarks)); if (open.length > 4) open.shift(); }
        const part = Math.min(1, (now - held.since) / 1000 / HOLD_SECONDS, held.frames / 3);
        if (turns) fill(Math.min(part, 0.95));
        if (turns ? part >= 1 : now - lastTaken > (faces.length ? 300 : 0)) {
          const pattern = await patternOf(best);
          if (!alive) break;
          faces.push(pattern); looks.push(step);
          if (step === "front") { straight = held.sum / held.frames; if (!turns) fill(faces.length / LOOKS_TO_FIND); }
          if (step === "one side") firstSide = side;
          lastTaken = performance.now();
          if (turns || faces.length >= LOOKS_TO_FIND) next();
        }
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    if (skipped && !turns) return { byName: true, seconds: (performance.now() - started) / 1000 };
    if (!alive || (step !== "done" && !skipped)) return { stopped: true, atEyes: step === "eyes", seconds: (performance.now() - started) / 1000 };
    if (turns && !skipped) { say("Done."); await new Promise((r) => setTimeout(r, 500)); }
    return { faces, looks, seconds: (performance.now() - started) / 1000 };
  } catch (e) {
    console.error(e);
    return { error: cameraError(e) };
  } finally {
    alive = false; cancelScan = null; stopTracks(); video.srcObject = null; $("cam").hidden = true;
  }
}
document.addEventListener("visibilitychange", () => { if (document.hidden) cancelScan?.(); });

function cameraError(e) {
  if (e.name === "NotAllowedError") return "The camera is blocked. If you just tapped Allow, tap the scan button again. If not: open this page in Chrome, tap the icon beside the web address, then Permissions, then turn Camera on.";
  if (e.name === "NotFoundError" || e.name === "OverconstrainedError") return "This device has no camera that the page can use.";
  if (e.name === "NotReadableError") return "Another app is using the camera. Close it and try again.";
  if (e.name === "NoCamera") return "This browser can't open the camera here. Open the link in Chrome; the web address must start with https.";
  return "The scan stopped because of a problem. Reload the page and try again. Saved families stay.";
}

/* ---------- 7. Pop-up questions ---------- */

function popup(...kids) {
  const d = $("dlg"); d.replaceChildren(...kids); d.showModal(); return d;
}
function ask(title, text, yes) {
  return new Promise((ok) => {
    const d = popup(h("form", { method: "dialog" }, h("h2", {}, title), h("p", {}, text),
      h("div", { className: "row" }, h("button", { value: "no" }, "Keep"), h("button", { value: "yes", className: "danger fill" }, yes))));
    d.returnValue = "no";
    d.onclose = () => { d.onclose = null; ok(d.returnValue === "yes"); };
  });
}

/* ---------- 8. Screens ---------- */

const familyById = (id) => db.families.find((f) => f.id === id);
function childById(id) {
  for (const family of db.families) { const child = family.children.find((c) => c.id === id); if (child) return { family, child }; }
}
const kids = (n) => `${n} child${n === 1 ? "" : "ren"}`;
const parentsText = (f) => f.parents.map((p) => p.name).join(" and ");
function show(...parts) {
  view.replaceChildren(...parts);
  if (!storeWorks) view.prepend(h("div", { className: "pad" }, h("p", { className: "bad" }, "This browser isn't letting the demo save. Records will be lost when you close the page. Try normal Chrome, not an Incognito tab.")));
}
function familyButton(f, extra) {
  return h("li", {}, h("button", { className: "item", onclick: () => go("f-" + f.id) },
    h("span", {}, parentsText(f), h("small", {}, `${f.area}, ${kids(f.children.length)}${extra ? ", " + extra : ""}`)), h("b", {}, "Open")));
}

const PICTURE = `<svg viewBox="0 0 360 230" role="img" aria-label="A mother holding a baby, with a scan frame around her face">
<circle cx="180" cy="128" r="118" fill="#2f74ea"/>
<path d="M78 230c4-62 38-92 82-98h40c46 6 78 38 82 98z" fill="#ff6b4a"/>
<path d="M124 86c0-42 24-66 56-66s56 24 56 66c0 26 8 44 20 62-22 12-128 12-152 0 14-18 20-36 20-62z" fill="#d94a2b"/>
<path d="M166 118h28v26c0 10-28 10-28 0z" fill="#a9673f"/>
<ellipse cx="180" cy="86" rx="34" ry="42" fill="#c98352"/>
<path d="M146 82c0-30 16-42 34-42s34 12 34 42c-8-18-20-26-34-28-14 2-26 10-34 28z" fill="#2a1712"/>
<g fill="#2a1712"><ellipse cx="167" cy="86" rx="3.6" ry="4.4"/><ellipse cx="193" cy="86" rx="3.6" ry="4.4"/></g>
<path d="M168 106c7 7 17 7 24 0" fill="none" stroke="#7a3420" stroke-width="3.4" stroke-linecap="round"/>
<path d="M150 230c-8-40 14-66 50-64 40 2 64 26 66 64z" fill="#fff"/>
<circle cx="214" cy="178" r="25" fill="#d8976a"/>
<path d="M190 174c2-20 14-24 25-24 13 0 23 8 24 22-12-8-34-10-49 2z" fill="#2a1712"/>
<path d="M203 182q4 4 8 0M219 182q4 4 8 0" fill="none" stroke="#2a1712" stroke-width="2.6" stroke-linecap="round"/>
<path d="M150 230c2-22 14-32 32-30 26 4 48 14 84 12 6 4 8 10 10 18z" fill="#a9673f"/>
<path d="M150 230c0-18 8-30 24-32l10 32z" fill="#ff6b4a"/>
<g fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"><path d="M118 44V20h24M242 44V20h-24M118 116v24h24M242 116v24h-24"/></g>
<path d="M110 80h140" stroke="#fff" stroke-width="3" stroke-dasharray="2 9" stroke-linecap="round"/>
</svg>`;

function homeScreen() {
  const pic = h("div"); pic.innerHTML = PICTURE;
  const n = db.families.length;
  show(
    h("section", { className: "hero" }, pic, h("h1", {}, "Find a child's vaccine record by a parent's face"),
      h("p", {}, "For families with no birth registration number, NID or phone.")),
    h("div", { className: "pad" },
      h("a", { className: "btn scan big", href: "#find" }, "Find a family"),
      h("a", { className: "btn primary big", href: "#register" }, "Register a family"),
      h("p", { className: "quiet" }, n ? `${n} famil${n === 1 ? "y" : "ies"} saved on this phone.` : "No families saved yet. Register one first, then try to find it."),
      howItWorks()));
}
function howItWorks() {
  return h("details", { id: "how" }, h("summary", {}, "How the demo works"), h("ul", {},
    h("li", {}, "The camera finds the face and marks 68 points on it, such as the eyes, nose and mouth."),
    h("li", {}, "Every scan asks the person to close both eyes and open them again. The demo compares small pictures of each eye with how it looked open. A still photo can't do this, even when the camera is moved around it."),
    h("li", {}, "When you register a face, the 68 points also show which way the head is turned. Each step fills only when the head is really in that position and held for a moment."),
    h("li", {}, "A ready-made face model turns the face into 128 numbers. The photo is thrown away and only the numbers are saved."),
    h("li", {}, "In a search, the new 128 numbers are compared with the saved ones. The closer they are, the more likely it's the same person."),
    h("li", {}, "The demo only suggests a family. A person has to confirm the name before a record opens."),
    h("li", {}, "All of this happens on the phone. The records are encrypted and stay in this browser."),
    h("li", {}, "The eye check is simple. A video of someone closing their eyes could still fool it, and some people may not be able to do it. Relatives can also look alike to the demo. A real version would need stronger checks.")));
}

/* Register */
const blankParent = () => ({ name: "", relation: "Mother", faces: null });
const blankChild = () => ({ name: "", dob: "", est: false });
let draft = null;
const blankDraft = () => ({ area: "", parents: [blankParent()], consent: false, children: [blankChild()] });
// The typed words survive a page reload (Chrome may reload after you allow the camera). Face patterns don't.
function keepDraft() {
  try { sessionStorage.setItem("draft", JSON.stringify(draft, (k, v) => (k === "faces" || k === "looks" ? null : v))); } catch {}
}
function dropDraft() { draft = null; try { sessionStorage.removeItem("draft"); } catch {} }
function getDraft() {
  if (!draft) { try { draft = JSON.parse(sessionStorage.getItem("draft")); } catch {} }
  return (draft ||= blankDraft());
}
function field(label, id, obj, key, props = {}) {
  const el = h("input", { id, autocomplete: "off", ...props });
  if (props.type === "checkbox") el.checked = obj[key]; else el.value = obj[key];
  el.oninput = () => { obj[key] = props.type === "checkbox" ? el.checked : el.value; keepDraft(); };
  return props.type === "checkbox" ? h("label", { className: "check" }, el, h("span", {}, label)) : h("label", {}, label, el);
}
function childFields(c, i) {
  return [field("Child's name", `child-name-${i}`, c, "name"),
    field("Date of birth", `child-dob-${i}`, c, "dob", { type: "date", max: today(), min: "2005-01-01" }),
    field("This date is an estimate", `child-est-${i}`, c, "est", { type: "checkbox" })];
}
function childProblem(c) {
  if (!c.name.trim()) return "Type the child's name.";
  if (!c.dob) return `Choose a date of birth for ${c.name.trim()}. If nobody knows it, pick the closest date and tick "estimate".`;
  if (c.dob > today() || c.dob < "2005-01-01") return `Check the date of birth for ${c.name.trim()}.`;
}
function registerScreen() {
  const d = getDraft();
  const parentPanel = (p, i) => {
    const note = h("p", { className: "bad", role: "alert" });
    const rel = h("select", { id: `parent-rel-${i}` }, ["Mother", "Father", "Guardian"].map((r) => h("option", {}, r)));
    rel.value = p.relation; rel.onchange = () => { p.relation = rel.value; keepDraft(); };
    const scan = async () => {
      if (!d.consent) { note.textContent = "First tick the box above to say this person agrees."; return; }
      note.textContent = "";
      const r = await scanFace({ title: `Scan ${p.name.trim() || "this parent"}`, turns: true });
      if (r.error) { note.textContent = r.error; return; }
      if (r.stopped) return;
      p.faces = r.faces; p.looks = r.looks;
      registerScreen();
      const twin = face.search(r.faces)[0];
      if (twin && twin.distance <= MATCH_LIMIT) alreadyHere(twin, p);
      else $(`parent-scan-${i}`)?.focus();
    };
    return h("div", { className: "panel" },
      h("h2", {}, i ? "Second parent (optional)" : "Parent"),
      field("Name", `parent-name-${i}`, p, "name"),
      h("label", {}, "Who are they to the child?", rel),
      p.faces ? h("p", { className: "ok" }, p.faces.length > 1 ? "✓ Face saved: front, one side and the other side" : "✓ Face saved: front only. Scan again to add the side looks.") : null,
      h("button", { type: "button", id: `parent-scan-${i}`, className: p.faces ? "" : "scan", onclick: scan }, p.faces ? "Scan again" : "Scan face"),
      note,
      i ? h("button", { type: "button", onclick: () => { d.parents.pop(); keepDraft(); registerScreen(); } }, "Remove second parent") : null);
  };
  const problem = h("p", { className: "bad", id: "reg-problem", role: "alert" });
  const submit = async () => {
    const bad = findProblem();
    if (bad) { problem.textContent = bad[0]; $(bad[1])?.focus(); return; }
    const f = { id: newId(), area: d.area.trim(), created: today(),
      parents: d.parents.map((p) => ({ name: p.name.trim(), relation: p.relation, faces: p.faces, looks: p.looks })),
      children: d.children.map((c) => ({ id: newId(), name: c.name.trim(), dob: c.dob, est: c.est, doses: [] })) };
    db.families.push(f); await save(); dropDraft(); go("f-" + f.id, true);
  };
  const findProblem = () => {
    if (!d.consent) return ["Tick the box to say everyone being scanned agrees.", "consent"];
    if (!d.area.trim()) return ["Type the area or address.", "area"];
    for (const [i, p] of d.parents.entries()) {
      if (!p.name.trim()) return ["Type the parent's name.", `parent-name-${i}`];
      if (!p.faces) return [`Scan ${p.name.trim()}'s face.`, `parent-scan-${i}`];
    }
    for (const [i, c] of d.children.entries()) { const t = childProblem(c); if (t) return [t, c.name.trim() ? `child-dob-${i}` : `child-name-${i}`]; }
  };
  show(h("form", { className: "pad", onsubmit: (e) => { e.preventDefault(); submit(); } },
    h("h1", {}, "Register a family"),
    h("div", {}, h("h2", {}, "Ask first"),
      h("p", { className: "quiet" }, "Say this out loud: \"I'll scan your face to find your child's vaccine record later. Your photo isn't kept, only a number pattern, and it stays on this phone. You can say no, and you can have it deleted.\""),
      field("Everyone being scanned agrees", "consent", d, "consent", { type: "checkbox" })),
    field("Area or address", "area", d, "area", { placeholder: "For example: Mirpur 10, Dhaka" }),
    d.parents.map(parentPanel),
    d.parents.length < 2 ? h("button", { type: "button", onclick: () => { d.parents.push({ ...blankParent(), relation: "Father" }); keepDraft(); registerScreen(); $("parent-name-1").focus(); } }, "Add a second parent (optional)") : null,
    d.children.map((c, i) => h("div", { className: "panel" }, h("h2", {}, d.children.length > 1 ? `Child ${i + 1}` : "Child"), childFields(c, i),
      d.children.length > 1 ? h("button", { type: "button", onclick: () => { d.children.splice(i, 1); keepDraft(); registerScreen(); } }, "Remove this child") : null)),
    h("button", { type: "button", onclick: () => { d.children.push(blankChild()); keepDraft(); registerScreen(); $(`child-name-${d.children.length - 1}`).focus(); } }, "Add another child"),
    problem,
    h("button", { className: "primary big" }, "Save family")));
}
function alreadyHere(hit, p) {
  const f = hit.family;
  const d = popup(h("form", { method: "dialog" }, h("h2", {}, "This face may be registered already"),
    h("p", {}, `It looks like ${hit.parent.name} from ${f.area}, with ${kids(f.children.length)}. Is it the same person?`),
    h("button", { value: "open", className: "primary" }, "Same person, open that record"),
    h("button", { value: "new" }, "Different person, keep registering")));
  d.returnValue = "new";
  d.onclose = () => { d.onclose = null; if (d.returnValue === "open") { dropDraft(); go("f-" + f.id, true); } };
}

/* Find */
let lastResult = null;
function findScreen() {
  const note = h("p", { className: "bad", id: "find-note", role: "alert" });
  const scan = async () => {
    note.textContent = "";
    if (!db.families.length) { note.textContent = "No families are saved on this phone yet. Register one first."; return; }
    const r = await scanFace({ title: "Find a family", turns: false });
    if (r.error) { note.textContent = r.error; return; }
    const entry = { version: VERSION, time: new Date().toLocaleString("en-GB", { dateStyle: "short", timeStyle: "short" }), seconds: (r.seconds || 0).toFixed(1) };
    const log = async () => { db.log.unshift(entry); db.log.length = Math.min(db.log.length, 50); await save(); };
    if (r.byName || r.atEyes) { // the eyes never closed and opened: a photo, or a real person the check couldn't read
      Object.assign(entry, { closest: "", next: "", shown: "Stopped at eye check", answer: "" }); await log();
      if (location.hash !== "#find") return; // they already moved to another screen
      lastResult = null; findScreen(); $("find-note").textContent = "The eye check wasn't passed, so no search was made. Scan again, or search by name below."; if (r.byName) $("name-search").focus();
      return;
    }
    if (r.stopped) return;
    const all = face.search(r.faces);
    const hits = all.filter((x) => x.distance <= MATCH_LIMIT).slice(0, 3);
    Object.assign(entry, { closest: all[0].distance.toFixed(2), next: all[1]?.distance.toFixed(2) || "", shown: hits.length ? parentsText(hits[0].family) : "No match", answer: hits.length ? "Not answered" : "" });
    await log();
    lastResult = { hits, entry }; findScreen(); scrollTo(0, 0);
  };
  const out = h("ul", { className: "list" });
  const search = h("input", { id: "name-search", type: "search", autocomplete: "off", placeholder: "Parent, child or area" });
  search.oninput = () => {
    const q = search.value.trim().toLowerCase();
    if (!q) return out.replaceChildren();
    const hit = db.families.filter((f) => [f.area, ...f.parents.map((p) => p.name), ...f.children.map((c) => c.name)].some((t) => t.toLowerCase().includes(q)));
    out.replaceChildren(...(hit.length ? hit.map((f) => familyButton(f)) : [h("li", { className: "quiet" }, "Nothing saved with that name or area.")]));
  };
  show(h("div", { className: "pad" },
    h("h1", {}, "Find a family"),
    lastResult ? resultPanel(lastResult) : h("p", {}, "Scan the mother, father or guardian who was registered."),
    h("button", { className: "scan big", id: "scan-find", onclick: scan }, lastResult ? "Scan again" : "Scan a parent's face"), note,
    h("label", {}, "Or search by name", search), out));
}
function resultPanel({ hits, entry }) {
  const numbers = h("p", { className: "quiet" }, `Took ${entry.seconds} seconds. Closest distance ${entry.closest}; a match needs ${MATCH_LIMIT.toFixed(2)} or less.`);
  const answer = async (text, then) => { entry.answer = text; await save(); then(); };
  if (!hits.length) return h("div", { className: "panel", role: "status" }, h("h2", {}, "No match on this phone"),
    h("p", {}, "Try again in better light, search by name, or register the family. The child can still get today's vaccine."), numbers,
    h("a", { className: "btn", href: "#register" }, "Register a family"));
  return h("div", { className: "panel", role: "status" },
    h("h2", {}, hits.length > 1 ? "Which one is it?" : "Is this the right person?"),
    h("p", {}, "Ask their name before you open the record."),
    h("ul", { className: "list" }, hits.map((x) => h("li", {}, h("button", { className: "item", onclick: () => answer(`Yes: ${x.parent.name}`, () => { lastResult = null; go("f-" + x.family.id); }) },
      h("span", {}, x.parent.name, h("small", {}, `${x.family.area}, ${kids(x.family.children.length)}, distance ${x.distance.toFixed(2)}`)), h("b", {}, "Yes, open"))))),
    h("button", { onclick: () => answer("Wrong person", () => { lastResult = null; findScreen(); }) }, "No, not this person"), numbers);
}

/* Family */
function familyScreen(f) {
  const c = blankChild(), problem = h("p", { className: "bad", role: "alert" });
  const add = async (e) => {
    e.preventDefault();
    const bad = childProblem(c); if (bad) { problem.textContent = bad; return; }
    f.children.push({ id: newId(), name: c.name.trim(), dob: c.dob, est: c.est, doses: [] }); await save(); familyScreen(f);
  };
  show(h("div", { className: "pad" },
    h("div", {}, h("h1", {}, parentsText(f)), h("p", { className: "quiet" }, `${f.area}. ${f.parents.map((p) => `${p.name}: ${p.relation.toLowerCase()}`).join(", ")}. Registered ${nice(f.created)}.`)),
    h("h2", {}, "Which child is here today?"),
    h("ul", { className: "list" }, f.children.map((k) => h("li", {}, h("button", { className: "item", onclick: () => go("c-" + k.id) },
      h("span", {}, k.name, h("small", {}, `${k.est ? "About " : ""}${ageText(k.dob)}, ${k.doses.length} dose${k.doses.length === 1 ? "" : "s"} recorded`)), h("b", {}, "Open"))))),
    h("details", {}, h("summary", {}, "Add another child"), h("form", { className: "panel", onsubmit: add }, childFields(c, "new"), problem, h("button", { className: "primary" }, "Save child"))),
    h("button", { className: "danger", id: "delete-family", onclick: async () => {
      if (!(await ask("Delete this family?", `${parentsText(f)}, their face patterns and ${kids(f.children.length)} will be deleted from this phone. This can't be undone.`, "Delete"))) return;
      db.families = db.families.filter((x) => x !== f); await save(); go("records", true);
    } }, "Delete this family")));
}

/* Child */
function childScreen(f, k) {
  const now = today(), given = (v) => k.doses.find((d) => d.v === v);
  const about = (v) => ABOUT_VACCINE[v.split(" ")[0]];
  const row = (v, due) => {
    const g = given(v), late = !g && due <= now;
    return h("li", {}, h("button", { className: `item dose ${g ? "given" : late ? "due" : ""}`, onclick: () => doseForm(f, k, v) },
      h("span", {}, v, h("small", {}, about(v))),
      h("span", { className: "state" }, g ? `✓ ${nice(g.date)}` : [late ? "Due since " : "Due ", h("span", { style: "white-space:nowrap" }, nice(due))])));
  };
  const total = SCHEDULE.flatMap((s) => s.vaccines).length;
  show(h("div", { className: "pad" },
    h("div", {}, h("h1", {}, k.name), h("p", { className: "quiet" }, `Born ${k.est ? "about " : ""}${nice(k.dob)}${k.est ? " (estimated)" : ""}, ${ageText(k.dob)}. Parents: ${parentsText(f)}, ${f.area}.`)),
    h("p", { className: "ok", id: "dose-count" }, `${k.doses.length} of ${total} doses recorded`),
    h("button", { className: "primary big", id: "add-dose", onclick: () => doseForm(f, k) }, "Add a dose"),
    SCHEDULE.map((s) => { const due = dueDate(k.dob, s); return h("section", {}, h("h3", { className: "age" }, s.age), h("ul", { className: "list", style: "margin-top:8px" }, s.vaccines.map((v) => row(v, due)))); }),
    h("p", { className: "quiet" }, k.est ? "Due dates are rough because the date of birth is an estimate. " : "", "This schedule is for the demo. It isn't medical advice; follow the health worker.")));
}
function doseForm(f, k, v) {
  const steps = SCHEDULE.flatMap((s) => s.vaccines.map((name) => ({ name, due: dueDate(k.dob, s) })));
  const old = v && k.doses.find((d) => d.v === v);
  const open = steps.filter((s) => s.name === v || !k.doses.some((d) => d.v === s.name));
  if (!open.length) { popup(h("form", { method: "dialog" }, h("h2", {}, "All doses are recorded"), h("button", {}, "Close"))); return; }
  const pick = h("select", { id: "dose-vaccine", disabled: !!old }, open.map((s) => h("option", {}, s.name)));
  pick.value = v || open[0].name;
  const date = h("input", { id: "dose-date", type: "date", max: today(), min: k.dob, value: old ? old.date : today() });
  const warn = h("p", { className: "quiet", id: "dose-warn" }), bad = h("p", { className: "bad", role: "alert" });
  const check = () => {
    const s = steps.find((x) => x.name === pick.value), [, base, n] = pick.value.match(/^(.*) (\d)$/) || [], notes = [];
    if (date.value && date.value < s.due) notes.push(`That's earlier than the planned date, ${nice(s.due)}.`);
    if (n > 1) {
      const before = k.doses.find((d) => d.v === `${base} ${n - 1}`);
      if (!before) notes.push(`${base} ${n - 1} isn't recorded yet.`);
      else if (date.value && date.value <= before.date) notes.push(`It's not after ${base} ${n - 1}, given ${nice(before.date)}.`);
    }
    warn.textContent = notes.length ? `Check this: ${notes.join(" ")}` : ""; bad.textContent = "";
  };
  pick.onchange = date.oninput = check; check();
  const d = popup(h("form", { onsubmit: async (e) => {
    e.preventDefault();
    if (!date.value || date.value > today() || date.value < k.dob) { bad.textContent = "Choose a date between the birth date and today."; return; }
    if (old) old.date = date.value; else k.doses.push({ v: pick.value, date: date.value });
    await save(); d.close(); childScreen(f, k);
  }, noValidate: true }, h("h2", {}, old ? "Change this dose" : `Dose for ${k.name}`), h("label", {}, "Vaccine", pick), h("label", {}, "Date given", date), warn, bad,
    h("div", { className: "row" }, h("button", { type: "button", onclick: () => d.close() }, "Cancel"), h("button", { className: "primary", id: "dose-save" }, "Save dose")),
    old ? h("button", { type: "button", className: "danger", onclick: async () => { k.doses = k.doses.filter((x) => x !== old); await save(); d.close(); childScreen(f, k); } }, "Remove this dose") : null));
}

/* Records */
function recordsScreen() {
  show(h("div", { className: "pad" }, h("h1", {}, "Records on this phone"), h("p", { className: "quiet" }, `Demo version ${VERSION}`),
    db.families.length ? h("ul", { className: "list" }, db.families.map((f) => familyButton(f))) : h("p", {}, "Nothing saved yet."),
    h("h2", {}, "Test log"),
    h("p", { className: "quiet" }, "Your last 50 face searches, for your test results. Write down who was really being scanned; the demo can't know that."),
    db.log.length ? h("div", { className: "scroll" }, h("table", { id: "log" }, h("thead", {}, h("tr", {}, ["Demo", "When", "Seconds", "Closest", "Next", "Shown", "Answer"].map((t) => h("th", {}, t)))),
      h("tbody", {}, db.log.map((l) => h("tr", {}, [l.version ? "v" + l.version : "v1 or v2", l.time, l.seconds, l.closest, l.next, l.shown, l.answer].map((t) => h("td", {}, t))))))) : h("p", {}, "No searches yet."),
    howItWorks(),
    h("button", { className: "danger", id: "delete-all", onclick: async () => {
      if (!(await ask("Delete everything?", "Every family, face pattern, dose and test log on this phone will be deleted. This can't be undone.", "Delete all"))) return;
      db = { families: [], log: [] }; lastResult = null; dropDraft();
      try { await store.wipe(); } catch (e) { console.error(e); storeWorks = false; }
      recordsScreen();
    } }, "Delete everything")));
}

/* ---------- 9. Moving between screens ---------- */

function go(name, replace) {
  if (location.hash === "#" + name) return route();
  if (replace) { history.replaceState(null, "", "#" + name); route(); } else location.hash = name;
}
function route() {
  cancelScan?.(); if ($("dlg").open) $("dlg").close();
  const name = location.hash.slice(1) || "home";
  $("back").hidden = name === "home"; $("more").hidden = name === "records";
  if (name !== "find") lastResult = null;
  const f = name.startsWith("f-") && familyById(name.slice(2)), c = name.startsWith("c-") && childById(name.slice(2));
  if (f) familyScreen(f);
  else if (c) childScreen(c.family, c.child);
  else if (name === "register") registerScreen();
  else if (name === "find") findScreen();
  else if (name === "records") recordsScreen();
  else { $("back").hidden = true; homeScreen(); }
  try { sessionStorage.setItem("screen", name); } catch {}
  scrollTo(0, 0);
}
$("back").onclick = () => {
  const c = location.hash.startsWith("#c-") && childById(location.hash.slice(3));
  go(c ? "f-" + c.family.id : "home");
};
addEventListener("hashchange", route);

(async () => {
  try { await store.load(); } catch (e) { console.error(e); storeWorks = false; }
  // If the page reloaded (for example after allowing the camera), go back to the same screen.
  try { const s = sessionStorage.getItem("screen"); if (!location.hash && s && s !== "home") history.replaceState(null, "", "#" + s); } catch {}
  route();
  startLoading();
  // On a normal website, keep a copy of the files so the demo also opens without internet.
  if (window === window.top && "serviceWorker" in navigator && location.protocol === "https:" || location.hostname === "localhost") navigator.serviceWorker?.register("sw.js").catch(() => {});
})();

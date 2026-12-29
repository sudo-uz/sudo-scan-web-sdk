// Runs the WebAssembly reader off the main thread.
// first message: { licence: "<key>" }: the engine checks the key (for this host and today) before it
//      loads the models; then { ready: true, licence: info } or { ready: false, error, licence: info }
//      (info: { status, id, to, domains, exp, days, host }, status "ok" | "missing" | "malformed" |
//      "version" | "signature" | "domain" | "expired")
// in:  { id, bitmap: ImageBitmap, maxSide?: number, video?: bool, batch?: bool, hint?: {n, quad} }   (bitmap is transferred)
//      video: a live camera frame (light search per frame); otherwise a photo (thorough search)
//      batch: read every code in the image (many codes at once; no tracking, the hint is ignored)
//      hint: the previous frame's symbol (out.hint of an earlier result, frame px): re-fitted first,
//      without the locator network (live tracking). hint.acc (Float32Array, n x n) + hint.frames:
//      the summed module evidence ("ev") of earlier frames for that symbol (multi-frame decoding)
// out: { id, out: { w, h, results: [...], stats: {...}, ms_grab, ms_all } } or { id, error }
import createDMReader from "./dmreader.js";

let M = null;
let gotKey;
const keyArrived = new Promise((r) => { gotKey = r; });

function licenceError(info) {
  const msg = {
    missing: "no licence key (DMScanner.create({ licenceKey }))",
    malformed: "the licence key is damaged or incomplete: copy it again",
    version: "the licence key needs a newer dm-scanner version",
    signature: "the licence key is not genuine",
    domain: `this licence key is not for ${info.host || "this page"} (it is for: ${(info.domains || []).join(", ")})`,
    expired: `the licence key expired on ${info.exp}`,
  }[info.status] || "licence check failed: " + info.status;
  const e = new Error("dm-scanner licence: " + msg);
  e.licence = info;
  return e;
}

const ready = (async () => {
  M = await createDMReader();
  const kp = M.stringToNewUTF8(await keyArrived);
  const info = JSON.parse(M.UTF8ToString(M._dm_licence(kp)));
  M._free(kp);
  if (info.status !== "ok") throw licenceError(info);
  for (const [kind, url] of [[0, "models/locator.bin"], [1, "models/module_cnn.bin"]]) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`cannot fetch ${url}: ${res.status}`);
    const buf = new Uint8Array(await res.arrayBuffer());
    const p = M._malloc(buf.length);
    M.HEAPU8.set(buf, p);
    const ok = M._dm_load(kind, p, buf.length);
    M._free(p);
    if (!ok) throw new Error(`model rejected: ${url}`);
  }
  // optional: small locator for camera frames (weak phones); without it the full one is used
  const res = await fetch("models/locator_small.bin");
  if (res.ok && !(res.headers.get("content-type") || "").includes("text/html")) {   // not a host's fallback page
    const buf = new Uint8Array(await res.arrayBuffer());
    const p = M._malloc(buf.length);
    M.HEAPU8.set(buf, p);
    if (!M._dm_load(2, p, buf.length)) console.warn("models/locator_small.bin rejected");
    M._free(p);
  }
  return info;
})();
ready.then((licence) => self.postMessage({ ready: true, licence }),
  (e) => self.postMessage({ ready: false, error: String(e && e.message || e), licence: e && e.licence }));

let canvas = null;
let ctx = null;

self.onmessage = async (e) => {
  if ("licence" in e.data) { gotKey(String(e.data.licence || "")); return; }
  const { id, bitmap, maxSide = 4096, video = false, batch = false, hint = null } = e.data;
  try {
    await ready;
    const t0 = performance.now();
    // Browsers cap canvas size (iOS ~16 MP): very large photos are scaled down.
    const s = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const w = Math.round(bitmap.width * s), h = Math.round(bitmap.height * s);
    if (!canvas || canvas.width !== w || canvas.height !== h) {
      canvas = new OffscreenCanvas(w, h);
      ctx = canvas.getContext("2d", { willReadFrequently: true });
    }
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close();
    const rgba = ctx.getImageData(0, 0, w, h).data;
    const t1 = performance.now();
    const p = M._malloc(rgba.length);
    M.HEAPU8.set(rgba, p);               // HEAPU8 read after malloc: memory may have grown
    let hp = 0, ap = 0, frames = 0;
    if (hint && hint.n > 0) {
      hp = M._malloc(9 * 8);
      M.HEAPF64.set([hint.inv ? -hint.n : hint.n, ...hint.quad.map((v) => v * s)], hp / 8);   // -n: light-on-dark
      if (hint.acc && hint.frames > 0 && hint.acc.length === hint.n * hint.n) {
        ap = M._malloc(hint.acc.length * 4);
        M.HEAPF32.set(hint.acc, ap / 4);
        frames = hint.frames;
      }
    }
    const mode = (video ? 1 : 0) | (batch ? 2 : 0);
    const json = M.UTF8ToString(M._dm_read_rgba(p, w, h, mode, hp, ap, frames));
    M._free(p);
    if (hp) M._free(hp);
    if (ap) M._free(ap);
    const out = JSON.parse(json);
    if (out.error) throw new Error("dm-scanner " + out.error);   // e.g. the key expired while the page was open
    out.scale = s;                        // results are in the (scaled) frame's px
    if (out.hint && s !== 1) out.hint.quad = out.hint.quad.map((v) => v / s);   // hints in frame px
    out.ms_grab = t1 - t0;
    out.ms_all = performance.now() - t0;
    self.postMessage({ id, out });
  } catch (err) {
    self.postMessage({ id, error: String(err && err.stack || err) });
  }
};

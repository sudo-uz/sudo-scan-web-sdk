// dm-scanner: our DataMatrix reader (WebAssembly, in Web Workers) for any web page.
//
//   const scanner = await DMScanner.create({ base: "/dm-scanner/", licenceKey: "DM1...." });
//   const { results } = await scanner.readImage(file);                 // photo: thorough search
//   await scanner.startCamera(videoEl, { onCode: (r) => ..., onFrame: (f) => ... });
//   scanner.stopCamera();  scanner.destroy();
//
// The engine files (worker.js, dmreader.js/.wasm, models/) are served as static files under `base`
// (the Vite plugin `dm-scanner/vite` does that, or copy `assets/` to your public folder).
// Nothing is sent anywhere: everything runs in the browser. The licence key is checked offline,
// inside the engine, for the page's host and today's date.

const HINT_MAX_AGE = 6;     // frames a tracked symbol may keep fitting without a read before the network looks again

/** @param {number} [n] */
function autoWorkers(n) {
  const cores = (typeof navigator !== "undefined" && navigator.hardwareConcurrency) || 4;
  const auto = Math.max(1, Math.min(3, Math.floor(cores / 2)));
  return Math.max(1, Math.min(4, n || auto));
}

function sameQuad(a, b) {   // same corners in the same order, within 35 % of the side
  const side = Math.hypot(b[2] - b[0], b[3] - b[1]);
  for (let i = 0; i < 4; i++) if (Math.hypot(a[2 * i] - b[2 * i], a[2 * i + 1] - b[2 * i + 1]) > 0.35 * side) return false;
  return true;
}

// Back lens. Phones with several back lenses may open the ultra-wide (0.5x) one for facingMode
// "environment". lens "main" switches to the main (1x) lens: iOS "Back Camera" (not Ultra Wide /
// Dual Wide / Triple / Telephoto), Android "camera2 0" (the primary back camera).
const LENS_OTHER = /ultra|wide|tele|macro|depth|dual|triple|infrared|\bir\b|сверх|широк|теле|макро|двойн|тройн/i;
const isBackLabel = (l) => /back|rear|environment|задн|тыл|orqa|arka|hinten|arrière|trasera|traseira/i.test(l);
const MAIN_KEY = "dm-scanner-main-lens";
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* no storage */ } },
};
function backCameras(devices) {
  return devices.filter((d) => d.kind === "videoinput" && d.label && isBackLabel(d.label));
}
function mainBackLens(devices) {
  const back = backCameras(devices);
  if (back.length < 2) return null;
  const android = back.find((d) => /^camera2? 0\b/.test(d.label));
  if (android) return android.deviceId;
  const plain = back.filter((d) => !LENS_OTHER.test(d.label));
  return plain.length === 1 ? plain[0].deviceId : null;
}

async function openBackCamera(lens, facingMode, w, h) {
  const gum = (video) => navigator.mediaDevices.getUserMedia({ audio: false, video: { ...video, width: { ideal: w }, height: { ideal: h } } });
  const env = { facingMode: { ideal: facingMode } };
  const auto = lens === "main" && facingMode === "environment";
  const want = auto ? store.get(MAIN_KEY) : lens === "main" || lens === "default" ? null : lens;
  let s = null;
  if (want) {
    try { s = await gum({ deviceId: { exact: want } }); } catch { if (auto) store.set(MAIN_KEY, null); }
  }
  if (!s) s = await gum(env);
  if (auto) {
    const main = mainBackLens(await navigator.mediaDevices.enumerateDevices().catch(() => []));
    const cur = s.getVideoTracks()[0].getSettings().deviceId;
    if (main && main !== cur) {
      s.getTracks().forEach((t) => t.stop());
      try { s = await gum({ deviceId: { exact: main } }); } catch { s = await gum(env); }
    }
    if (main && s.getVideoTracks()[0].getSettings().deviceId === main) store.set(MAIN_KEY, main);
  }
  const t = s.getVideoTracks()[0];          // a zoomable camera opened below 1x: back to 1x
  const zc = t.getCapabilities ? t.getCapabilities().zoom : null;
  if (lens !== "default" && zc && zc.min < 1 && zc.max >= 1 && (t.getSettings().zoom ?? 1) < 1) {
    await t.applyConstraints({ advanced: [{ zoom: 1 }] }).catch(() => {});
  }
  return s;
}

function toResults(out) {   // quads back to the source image's pixels (the worker scales very large images down)
  const s = out.scale || 1;
  return out.results.map((r) => ({ text: r.text, size: r.n, gs1: r.gs1, quad: r.quad.map((v) => v / s), score: r.score, attempt: r.attempt }));
}

export class DMScanner {
  /**
   * Starts the workers and resolves when the first one has loaded the engine and models.
   * @param {import("./index").DMScannerOptions} [opts]
   */
  static async create(opts = {}) {
    const s = new DMScanner(opts);
    await s.ready;
    return s;
  }

  /** @param {import("./index").DMScannerOptions} [opts] */
  constructor(opts = {}) {
    let base = opts.base ?? "/dm-scanner/";
    if (!base.endsWith("/")) base += "/";
    this.base = new URL(base, typeof location !== "undefined" ? location.href : undefined).href;
    this.maxSide = opts.maxSide ?? 4096;
    this._key = String(opts.licenceKey ?? opts.licenseKey ?? "");
    this.licence = null;        // { id, to, domains, exp, days, host } once the engine accepted the key
    this._pool = [];
    this._queue = [];
    this._id = 1;
    this._cam = null;           // { session, stream, track, video, ownsStream }
    this._session = 0;
    this._destroyed = false;
    const n = autoWorkers(opts.workers === "auto" ? 0 : opts.workers);
    this.ready = new Promise((resolve, reject) => {
      let failed = 0;
      for (let i = 0; i < n; i++) {
        this._addWorker(() => resolve(this), (err) => { if (++failed === n) reject(err); });
      }
    });
    this.ready.catch(() => {});  // create() rethrows; a bare constructor user awaits .ready
  }

  /** Workers that have loaded the engine. */
  get workers() { return this._pool.filter((p) => p.ready).length; }

  _addWorker(onReady, onFail) {
    const p = { w: new Worker(new URL("worker.js", this.base), { type: "module" }), ready: false, busy: false, job: null };
    p.w.postMessage({ licence: this._key });
    p.w.onmessage = (e) => {
      const m = e.data;
      if ("ready" in m) {
        p.ready = m.ready;
        if (m.ready) {
          if (!this.licence && m.licence) {
            this.licence = m.licence;
            if (m.licence.days <= 14) console.warn(`dm-scanner: the licence key expires on ${m.licence.exp} (${m.licence.days} days left)`);
          }
          onReady();
        } else {
          const err = new Error(m.licence ? m.error : "dm-scanner: engine failed to load: " + m.error);
          if (m.licence) { err.name = "DMLicenceError"; err.code = m.licence.status; err.licence = m.licence; }
          onFail(err);
          this._drop(p);
        }
        this._dispatch();
        return;
      }
      const job = p.job;
      p.job = null;
      p.busy = false;
      if (job) m.error ? job.reject(new Error(m.error)) : job.resolve(m.out);
      this._dispatch();
    };
    p.w.onerror = (e) => {
      if (!p.ready) onFail(new Error("dm-scanner: cannot start worker " + new URL("worker.js", this.base) + ": " + (e.message || "load error")));
      if (p.job) p.job.reject(new Error("dm-scanner: worker error: " + (e.message || e)));
      this._drop(p);
    };
    this._pool.push(p);
  }

  _drop(p) {
    p.w.terminate();
    this._pool = this._pool.filter((q) => q !== p);
    if (!this._pool.length) for (const j of this._queue.splice(0)) j.reject(new Error("dm-scanner: no working engine"));
  }

  _dispatch() {
    for (const p of this._pool) {
      if (!this._queue.length) return;
      if (!p.ready || p.busy) continue;
      p.job = this._queue.shift();
      p.busy = true;
      p.w.postMessage(p.job.msg, p.job.transfer);
    }
  }

  _read(bitmap, opts) {
    if (this._destroyed) { bitmap.close(); return Promise.reject(new Error("dm-scanner: destroyed")); }
    return new Promise((resolve, reject) => {
      this._queue.push({ msg: { id: this._id++, bitmap, maxSide: this.maxSide, ...opts }, transfer: [bitmap], resolve, reject });
      this._dispatch();
    });
  }

  /**
   * Reads one image with the thorough search (photos, uploads). `quad` is in the image's own pixels.
   * @param {ImageBitmapSource} source File/Blob, <img>, <canvas>, <video>, ImageBitmap, ImageData
   * @param {{ video?: boolean, batch?: boolean }} [opts] video: true = the light per-frame search (faster,
   *   finds less); batch: true = every code in the image (several codes at once)
   */
  async readImage(source, opts = {}) {
    const bmp = await createImageBitmap(source);   // a copy: the caller's ImageBitmap stays usable
    const width = bmp.width, height = bmp.height;
    const out = await this._read(bmp, { video: !!opts.video, batch: !!opts.batch });
    return { results: toResults(out), width, height, ms: out.ms_all };
  }

  /**
   * Opens the camera into `video` (or uses the stream already playing in it) and reads frames
   * continuously. Resolves when frames are flowing; reading goes on until stopCamera().
   * @param {HTMLVideoElement} video
   * @param {import("./index").CameraOptions} [opts]
   */
  async startCamera(video, opts = {}) {
    await this.ready;
    this.stopCamera();
    const my = ++this._session;
    let stream = video.srcObject instanceof MediaStream && video.srcObject.active && !opts.constraints ? video.srcObject : null;
    const ownsStream = !stream;
    if (!stream) {
      const [w, h] = opts.resolution ?? [1920, 1080];
      stream = opts.constraints
        ? await navigator.mediaDevices.getUserMedia({ audio: false, video: opts.constraints })
        : await openBackCamera(opts.lens ?? "main", opts.facingMode ?? "environment", w, h);
      if (my !== this._session) { stream.getTracks().forEach((t) => t.stop()); throw new Error("dm-scanner: camera start cancelled"); }
    }
    const track = stream.getVideoTracks()[0];
    const caps = track && track.getCapabilities ? track.getCapabilities() : {};
    if (caps.focusMode && caps.focusMode.includes("continuous")) {
      track.applyConstraints({ advanced: [{ focusMode: "continuous" }] }).catch(() => {});
    }
    video.muted = true;
    video.playsInline = true;
    video.setAttribute("playsinline", "");
    if (video.srcObject !== stream) video.srcObject = stream;
    await video.play();
    this._cam = { session: my, stream, track, video, ownsStream, torch: false };
    this._loop(my, video, opts);
    return { torch: !!caps.torch, width: video.videoWidth, height: video.videoHeight, label: track ? track.label : "",
      deviceId: track ? track.getSettings().deviceId : undefined };
  }

  /**
   * Back cameras with labels (for a lens picker; pass a deviceId as `lens`). Labels are only known
   * after camera permission: call it after the first startCamera.
   */
  static async listCameras() {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const main = mainBackLens(devices);
    return backCameras(devices).map((d) => ({ deviceId: d.deviceId, label: d.label, main: d.deviceId === main }));
  }

  /** Stops reading; stops the camera if startCamera opened it. */
  stopCamera() {
    this._session++;
    const c = this._cam;
    this._cam = null;
    if (!c) return;
    if (c.ownsStream) {
      c.stream.getTracks().forEach((t) => t.stop());
      if (c.video.srcObject === c.stream) c.video.srcObject = null;
    }
  }

  /** Torch (flashlight) on/off; resolves false when the camera has none. */
  async setTorch(on) {
    const c = this._cam;
    if (!c || !c.track) return false;
    try {
      await c.track.applyConstraints({ advanced: [{ torch: !!on }] });
      c.torch = !!on;
      return true;
    } catch { return false; }
  }

  get scanning() { return !!this._cam; }

  /** Stops the camera and the workers. */
  destroy() {
    this.stopCamera();
    this._destroyed = true;
    for (const p of this._pool) p.w.terminate();
    this._pool = [];
    for (const j of this._queue.splice(0)) j.reject(new Error("dm-scanner: destroyed"));
  }

  // Live loop: one frame in flight per worker. Each frame carries the latest hint (where the code
  // was): the worker re-fits there without the network (tracking, ~20 ms). A hint that keeps fitting
  // without a read is dropped after HINT_MAX_AGE frames, so the network looks again. While the same
  // symbol is followed, the module evidence of frames that did not read is summed and sent along;
  // a frame that cannot read on its own tries the sum (glare that moves, noise).
  _loop(my, video, opts) {
    const alive = () => this._session === my && !this._destroyed;
    const repeatMs = opts.repeatAfterMs ?? Infinity;
    const lastSeen = new Map();      // text -> time last reported (onCode)
    let inflight = 0, seq = 0, shown = 0, frames = 0, t0 = null;
    let hint = null, hintSeq = 0, hintAge = 0;
    let acc = null, accN = 0, accFrames = 0, accQuad = null;
    const resetAcc = () => { acc = null; accN = 0; accFrames = 0; accQuad = null; };

    const handle = (out, mySeq) => {
      frames++;
      const h = out.hint;
      const newer = mySeq > hintSeq;
      if (newer) hintSeq = mySeq;
      let adopted = false;
      if (out.results.length) {
        if (newer || !hint) { hint = h ? { n: h.n, quad: h.quad, score: h.score, inv: !!h.inv } : null; hintAge = 0; }
      } else if (h && (!hint || h.same || h.score >= hint.score - 0.1 || (newer && hintAge >= 2))) {
        hintAge = h.same ? hintAge + 1 : 0;
        hint = { n: h.n, quad: h.quad, score: h.score, inv: !!h.inv };
        adopted = true;
      } else if (hint && newer) hintAge++;
      if (hint && hintAge > HINT_MAX_AGE) hint = null;
      if (!hint) { hintAge = 0; resetAcc(); }
      if (out.results.length) resetAcc();
      else if (h && h.ev && h.ev.length === h.n * h.n) {
        if (accFrames && h.n === accN && sameQuad(h.quad, accQuad)) {
          for (let i = 0; i < acc.length; i++) acc[i] += h.ev[i];
          accFrames++;
          accQuad = h.quad;
        } else if (adopted) {
          acc = Float32Array.from(h.ev); accN = h.n; accFrames = 1; accQuad = h.quad;
        }
      }

      const results = toResults(out);
      const now = performance.now();
      if (opts.onCode) {
        for (const r of results) {
          const last = lastSeen.get(r.text);
          if (last != null && now - last < repeatMs) { lastSeen.set(r.text, now); continue; }
          lastSeen.set(r.text, now);
          opts.onCode(r);
          if (!alive()) return;     // onCode may stop the camera
        }
      }
      if (opts.onFrame && mySeq > shown) {   // results arrive out of order: report only newer frames
        shown = mySeq;
        const s = out.stats;
        opts.onFrame({
          results, width: video.videoWidth, height: video.videoHeight,
          ms: out.ms_all, tracked: !!s.tracked,
          fps: t0 != null && now > t0 ? frames / ((now - t0) / 1000) : 0,
          workers: this.workers,
        });
      }
      if (results.length && opts.stopOnRead) this.stopCamera();
    };

    let frameNo = 0, grabbedNo = -1, waiting = false;
    const rvfc = typeof video.requestVideoFrameCallback === "function";
    if (rvfc) {
      const onFrame = () => {
        if (!alive()) return;
        frameNo++;
        if (waiting) { waiting = false; pump(); }
        video.requestVideoFrameCallback(onFrame);
      };
      video.requestVideoFrameCallback(onFrame);
    }

    const pump = async () => {
      while (alive() && inflight < Math.max(1, this.workers)) {
        if (video.readyState < 2 || !video.videoWidth) { setTimeout(pump, 50); return; }
        if (rvfc && frameNo === grabbedNo) { waiting = true; return; }   // only new camera frames
        grabbedNo = frameNo;
        inflight++;
        const mySeq = ++seq;
        let bmp;
        try {
          bmp = await createImageBitmap(video);
        } catch {
          inflight--;
          setTimeout(pump, 100);
          return;
        }
        if (!alive()) { bmp.close(); inflight--; return; }
        if (t0 == null) t0 = performance.now();
        const hm = hint && accFrames && accN === hint.n ? { ...hint, acc, frames: accFrames } : hint;
        // batch: every code in view, no tracking (tracking follows one code)
        this._read(bmp, opts.batch ? { video: true, batch: true } : { hint: hm, video: true }).then((out) => {
          inflight--;
          if (alive()) { handle(out, mySeq); pump(); }
        }, (e) => {
          inflight--;
          if (!alive()) return;
          if (opts.onError) opts.onError(e);
          setTimeout(pump, 300);
        });
      }
    };
    pump();
  }
}

/**
 * Maps a quad from video/image pixels to CSS pixels of the element showing it (object-fit
 * contain, cover or fill; centred). For drawing outlines over a <video> or <img>.
 * @param {number[]} quad [x0,y0,...,x3,y3] in source pixels
 * @param {HTMLVideoElement|HTMLImageElement} el
 */
export function quadToElement(quad, el) {
  const sw = el.videoWidth || el.naturalWidth, sh = el.videoHeight || el.naturalHeight;
  const ew = el.clientWidth, eh = el.clientHeight;
  if (!sw || !sh) return quad.slice();
  const fit = getComputedStyle(el).objectFit;
  let kx, ky;
  if (fit === "fill") { kx = ew / sw; ky = eh / sh; }
  else { kx = ky = fit === "cover" ? Math.max(ew / sw, eh / sh) : Math.min(ew / sw, eh / sh); }
  const ox = (ew - sw * kx) / 2, oy = (eh - sh * ky) / 2;
  return quad.map((v, i) => (i % 2 ? v * ky + oy : v * kx + ox));
}

/** The text with GS separators (0x1D) shown as "<GS>", for display. */
export function showGS(text) {
  return text.replace(/\x1d/g, "<GS>");
}

export default DMScanner;

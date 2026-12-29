export interface DMScannerOptions {
  /** Licence key ("DM1...."), issued for your site's host names and valid until its expiry date.
   *  Checked offline inside the engine; create() rejects with a DMLicenceError when it does not fit. */
  licenceKey?: string;
  /** Same as licenceKey (US spelling). */
  licenseKey?: string;
  /** URL path where the engine files are served (worker.js, dmreader.*, models/). Default "/dm-scanner/".
   *  Under a Vite sub-path deployment: `import.meta.env.BASE_URL + "dm-scanner/"`. */
  base?: string;
  /** Number of engine workers (1-4). Default "auto": half the cores, at most 3. */
  workers?: number | "auto";
  /** Larger images are scaled down to this longest side before reading. Default 4096. */
  maxSide?: number;
}

export interface DMResult {
  /** Decoded text. GS1 codes keep their GS separators as "\x1d". */
  text: string;
  /** Symbol size in modules (e.g. 36 for 36x36). */
  size: number;
  /** True when the text has the GS1 marking-code shape (01 + GTIN, 21 + serial, GS + 9x AIs). */
  gs1: boolean;
  /** Corners [x0,y0, x1,y1, x2,y2, x3,y3] in source pixels; corner 0 is the corner of the L. */
  quad: number[];
  score: number;
  /** Which attempt of the reader decoded it (diagnostics). */
  attempt: string;
}

export interface ReadResult {
  results: DMResult[];
  width: number;
  height: number;
  /** Time in the worker, ms. */
  ms: number;
}

export interface FrameInfo {
  /** Codes read in this frame (may repeat every frame while the code is in view). */
  results: DMResult[];
  /** Video frame size (quads are in these pixels; see quadToElement). */
  width: number;
  height: number;
  ms: number;
  /** True when the frame was read by tracking the previous code (no locator network). */
  tracked: boolean;
  fps: number;
  workers: number;
}

export interface CameraOptions {
  /** Called once per distinct code text (again only after repeatAfterMs without seeing it). */
  onCode?: (result: DMResult) => void;
  /** Called for every read frame (newest only): for overlays and status. */
  onFrame?: (frame: FrameInfo) => void;
  onError?: (error: Error) => void;
  /** Report a code again once it has been out of view this long. Default: never (once per session). */
  repeatAfterMs?: number;
  /** Read every code in view (several codes at once). Frames are not tracked then, so each costs more. */
  batch?: boolean;
  /** Stop the camera after the first frame that reads a code. */
  stopOnRead?: boolean;
  /** Requested camera resolution. Default [1920, 1080]. */
  resolution?: [number, number];
  /** Default "environment" (back camera). */
  facingMode?: string;
  /** Back lens: "main" (default) = the main 1x lens, not the ultra-wide 0.5x one some phones open by
   *  default; "default" = whatever the browser picks; or a deviceId from DMScanner.listCameras(). */
  lens?: "main" | "default" | string;
  /** Full getUserMedia video constraints (overrides resolution/facingMode). */
  constraints?: MediaTrackConstraints;
}

export interface LicenceInfo {
  /** Key id. */
  id: string;
  /** Licensee. */
  to: string;
  /** Host names the key is for ("*.example.com": its subdomains). */
  domains: string[];
  /** Last valid day, YYYY-MM-DD (UTC). */
  exp: string;
  /** Days left until exp (0 = the last day). */
  days: number;
  /** This page's host name, as the engine saw it. */
  host: string;
}

/** create() / ready rejects with this when the licence key does not fit (name "DMLicenceError"). */
export interface DMLicenceError extends Error {
  code: "missing" | "malformed" | "version" | "signature" | "domain" | "expired";
  licence: LicenceInfo & { status: string };
}

export declare class DMScanner {
  /** Starts the workers; resolves when the engine is loaded. */
  static create(opts?: DMScannerOptions): Promise<DMScanner>;
  constructor(opts?: DMScannerOptions);
  readonly ready: Promise<DMScanner>;
  /** The accepted licence (null until ready). */
  readonly licence: LicenceInfo | null;
  readonly base: string;
  readonly workers: number;
  readonly scanning: boolean;
  /** Thorough read of one image (photos, uploads). */
  readImage(source: ImageBitmapSource, opts?: { video?: boolean; batch?: boolean }): Promise<ReadResult>;
  /** Opens the back camera into `video` (or uses the stream already in it) and reads continuously. */
  startCamera(video: HTMLVideoElement, opts?: CameraOptions): Promise<{ torch: boolean; width: number; height: number; label: string; deviceId?: string }>;
  /** Back cameras (labels known after camera permission); `main` marks the lens lens:"main" picks. */
  static listCameras(): Promise<{ deviceId: string; label: string; main: boolean }[]>;
  stopCamera(): void;
  setTorch(on: boolean): Promise<boolean>;
  destroy(): void;
}

/** Maps a quad from source pixels to CSS pixels of the <video>/<img> showing it (object-fit aware). */
export declare function quadToElement(quad: number[], el: HTMLVideoElement | HTMLImageElement): number[];
/** The text with GS separators shown as "<GS>". */
export declare function showGS(text: string): string;

export default DMScanner;

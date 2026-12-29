// Structural type (no import from "vite"): resolves even when the package is linked (file:) and
// assignable to Vite's Plugin.
/** Serves the dm-scanner engine files at `<base><path>/` in dev and copies them into the build. */
export default function dmScanner(opts?: {
  /** Folder name in the site. Default "dm-scanner" (matches DMScanner's default base "/dm-scanner/"). */
  path?: string;
}): { name: string; [hook: string]: any };

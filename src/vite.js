// Vite plugin: serves the engine files at <base>dm-scanner/ in dev and copies them into the build.
//
//   // vite.config.ts
//   import dmScanner from "dm-scanner/vite";
//   export default defineConfig({ plugins: [react(), dmScanner()] });
//
// The files are served as-is (not bundled): the worker loads dmreader.js, dmreader.wasm and the
// models relative to its own URL.
import { createReadStream, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ASSETS = join(dirname(fileURLToPath(import.meta.url)), "..", "assets");
const TYPES = { ".js": "text/javascript; charset=utf-8", ".wasm": "application/wasm", ".bin": "application/octet-stream" };

function listFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? listFiles(join(dir, d.name)) : [join(dir, d.name)]);
}

/** @param {{ path?: string }} [opts] path: folder name in the site, default "dm-scanner" */
export default function dmScanner(opts = {}) {
  const folder = (opts.path ?? "dm-scanner").replace(/^\/+|\/+$/g, "");
  let base = "/";
  return {
    name: "dm-scanner",
    configResolved(config) { base = config.base.endsWith("/") ? config.base : config.base + "/"; },
    configureServer(server) {
      const prefix = base + folder + "/";
      server.middlewares.use((req, res, next) => {
        const url = (req.url || "").split("?")[0];
        if (!url.startsWith(prefix)) return next();
        const rel = decodeURIComponent(url.slice(prefix.length));
        const file = join(ASSETS, rel);
        let st = null;
        if (!rel.includes("..") && file.startsWith(ASSETS + sep)) { try { st = statSync(file); } catch { /* missing */ } }
        if (!st || !st.isFile()) {        // a plain 404 (not the SPA fallback page): optional files are probed
          res.statusCode = 404;
          return res.end("not found");
        }
        res.setHeader("Content-Type", TYPES[extname(file)] || "application/octet-stream");
        res.setHeader("Content-Length", st.size);
        res.setHeader("Cache-Control", "no-cache");
        createReadStream(file).pipe(res);
      });
    },
    generateBundle() {
      for (const file of listFiles(ASSETS)) {
        const rel = relative(ASSETS, file).split(sep).join("/");
        this.emitFile({ type: "asset", fileName: `${folder}/${rel}`, source: readFileSync(file) });
      }
    },
  };
}

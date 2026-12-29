# Sudo Scan Web SDK (`dm-scanner`)

A fast DataMatrix reader for the browser, built for GS1 marking codes on product labels. It works
with React, Vue, plain JavaScript or anything else that runs in a web page.

- Reads from the **live camera** (point and scan, no zoom needed) and from **photos / uploads**.
- **Several codes at once** (batch mode), **light-on-dark** codes (white dots on a black box),
  mirrored codes, glare and blur.
- Its own WebAssembly engine in Web Workers. The page stays smooth, and it runs on weak Android phones too.
- **Nothing is sent anywhere.** Images never leave the device. The licence is also checked offline.
- About 2 MB of static files, loaded once and cached by the browser.

> **A licence key is required.** The SDK does not read codes without one.
> To get a key, contact **[@xiidot1303](https://t.me/xiidot1303) on Telegram**.

---

## Contents

1. [Licence key](#1-licence-key)
2. [Requirements](#2-requirements)
3. [Install](#3-install)
4. [Serve the engine files](#4-serve-the-engine-files): Vite, other bundlers, plain HTML
5. [Quick start](#5-quick-start)
6. [React and Vue components](#6-react-and-vue-components)
7. [API](#7-api)
8. [Errors and troubleshooting](#8-errors-and-troubleshooting)
9. [Updating](#9-updating)
10. [Terms](#10-terms)

---

## 1. Licence key

The engine works only with a licence key: one line of text that starts with `DM1.`.

**To get a key, write to [@xiidot1303](https://t.me/xiidot1303) on Telegram.** Tell us your
company name and which kind of key you need:

| Key | Works on | Limited by |
|---|---|---|
| **Domain key** | only your host names, e.g. `example.com`, `*.example.com` (its subdomains), `localhost` | host names + expiry date |
| **Any-domain key** | every host: any website, `localhost`, mobile-app WebViews (Capacitor, Cordova), `file://` | expiry date only |

- The key is valid through its expiry day (UTC). In the last 14 days the SDK prints a warning in
  the browser console. To renew, ask for a new key and replace the old one.
- The key is checked **offline, inside the engine**. No server is contacted, and scanning keeps
  working without internet.
- `*.example.com` covers `app.example.com` and `a.b.example.com`, but not `example.com` itself.
  Ask for both if you need both.

Keep the key in your app's configuration, for example a Vite env variable:

```sh
# .env.local
VITE_DM_LICENCE_KEY=DM1.xxxxxxxx.yyyyyyyy
```

The key ends up in your web page (all browser licences do). A domain key cannot be used on
someone else's site. An any-domain key can, so do not publish an any-domain key in a public repository.

## 2. Requirements

- **HTTPS** (or `http://localhost`): browsers allow the camera only on a secure origin.
- **WebAssembly SIMD and module workers:** Chrome / Edge 91+, Safari 16.4+ (iOS 16.4+), Firefox 114+.
- The engine files must be served **from the same origin as your page** (browsers do not start
  module workers from another origin, so a CDN on another domain will not work).
- `.wasm` files served as `application/wasm`.
- No special headers (COOP/COEP) are needed.

## 3. Install

With npm (needs `git` on the machine):

```sh
npm install github:sudo-uz/sudo-scan-web-sdk#v0.2.0
```

This adds `"dm-scanner": "github:sudo-uz/sudo-scan-web-sdk#v0.2.0"` to your `package.json`.
The package is imported as **`dm-scanner`**. Yarn and pnpm work the same way
(`yarn add github:sudo-uz/sudo-scan-web-sdk#v0.2.0`, `pnpm add ...`).

Without npm: download the repository (Code → Download ZIP, or a release tag). You need
`src/index.js` (the SDK, one ES module without dependencies) and the `assets/` folder (the engine).

## 4. Serve the engine files

The engine is a set of static files in `assets/`:

```
assets/worker.js           the Web Worker
assets/dmreader.js         WebAssembly loader
assets/dmreader.wasm       the engine
assets/models/*.bin        the neural network weights
```

They must be reachable under one URL folder of your site, by default **`/dm-scanner/`**.
They are loaded as-is, not bundled. Choose one of the following setups.

### a) Vite (React, Vue, Svelte, plain)

Add the plugin. It serves the files at `<base>dm-scanner/` in `vite dev` and copies them to
`dist/dm-scanner/` on `vite build`:

```ts
// vite.config.ts
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";        // or vue(), svelte(), ...
import dmScanner from "dm-scanner/vite";

export default defineConfig({
  plugins: [react(), dmScanner()],
});
```

Then create the scanner with `base: import.meta.env.BASE_URL + "dm-scanner/"`, which also works
when your app is deployed under a sub-path. The folder name can be changed:
`dmScanner({ path: "scanner-files" })`.

### b) Webpack, Next.js, Angular, Create React App, others

Copy the engine files into your public (static) folder as `dm-scanner/`:

```sh
cp -r node_modules/dm-scanner/assets public/dm-scanner        # Next.js, CRA, Vite without the plugin
# Angular: copy to src/assets/dm-scanner and use base: "/assets/dm-scanner/"
```

Add it to your build so it stays in sync after updates, e.g. in `package.json`:

```json
"scripts": { "postinstall": "rm -rf public/dm-scanner && cp -r node_modules/dm-scanner/assets public/dm-scanner" }
```

Next.js: the SDK uses the browser (camera, workers). Create it only on the client, for example
inside `useEffect` or in a component loaded with `dynamic(() => import(...), { ssr: false })`.

### c) Plain HTML, no build tools

Put the files on your web server:

```
your-site/
  index.html
  dm-scanner/
    dm-scanner.js          <- src/index.js from this repository
    worker.js              <- everything from assets/
    dmreader.js
    dmreader.wasm
    models/
```

```html
<video id="video" playsinline muted style="width:100%"></video>
<ul id="codes"></ul>
<script type="module">
  import { DMScanner } from "/dm-scanner/dm-scanner.js";

  const scanner = await DMScanner.create({
    base: "/dm-scanner/",
    licenceKey: "DM1.xxxxxxxx.yyyyyyyy",
  });
  await scanner.startCamera(document.getElementById("video"), {
    onCode: (r) => {
      const li = document.createElement("li");
      li.textContent = r.text;
      document.getElementById("codes").append(li);
    },
  });
</script>
```

### Server settings

Most servers already send the right type for `.wasm`. If yours does not (nginx before 1.21, some
custom servers), add it. Example for nginx:

```nginx
types { application/wasm wasm; }
location /dm-scanner/ {
    add_header Cache-Control "no-cache";   # or long caching with a versioned folder name, see "Updating"
}
```

Apache (`.htaccess`): `AddType application/wasm .wasm`.

## 5. Quick start

```ts
import { DMScanner, showGS } from "dm-scanner";

// Once per app: checks the licence key, starts the workers and loads the engine (~2 MB, cached).
const scanner = await DMScanner.create({
  base: import.meta.env.BASE_URL + "dm-scanner/",
  licenceKey: import.meta.env.VITE_DM_LICENCE_KEY,
});

// A photo or an upload: thorough search
const { results } = await scanner.readImage(file);       // File, Blob, <img>, <canvas>, ImageBitmap, ...
for (const r of results) console.log(showGS(r.text), r.gs1, r.size);

// The live camera, into a <video playsinline muted> element
await scanner.startCamera(videoEl, {
  onCode: (r) => save(r.text),         // once per distinct code
  onFrame: (f) => draw(f.results),     // every read frame: outlines, fps
  repeatAfterMs: 3000,                 // report the same code again after 3 s out of view
});
await scanner.setTorch(true);          // returns false when the phone has no torch
scanner.stopCamera();

scanner.destroy();                     // when the app no longer needs it: stops the workers
```

**Several codes at once** (a box of labels): `scanner.readImage(file, { batch: true })` returns
every code in the photo. For the camera, `startCamera(video, { batch: true, onCode })` reports
each code as it comes into view.

**GS1 marking codes:** the text keeps the GS separator as the character `\x1d`, exactly as it is
in the code. Send it like that to your back end. `showGS(text)` replaces it with `<GS>` for display.

**Drawing outlines:** `quadToElement(r.quad, videoEl)` turns a code's corners into CSS pixels of
the `<video>` (or `<img>`), with `object-fit` taken into account. Use them to draw an SVG or canvas
overlay on top.

## 6. React and Vue components

Ready-made components to copy into your app: camera view, outlines, torch and photo button.
Both share one scanner for the whole app:

- React: [`examples/DMScannerView.tsx`](examples/DMScannerView.tsx)
- Vue 3: [`examples/DMScannerView.vue`](examples/DMScannerView.vue)

```tsx
<DMScannerView onCode={(r) => console.log(r.text)} />          // React
<DMScannerView @code="(r) => console.log(r.text)" />           <!-- Vue -->
```

They read the key from `import.meta.env.VITE_DM_LICENCE_KEY`.

## 7. API

TypeScript types are included (`src/index.d.ts`).

### `DMScanner.create(options): Promise<DMScanner>`

| Option | Default | |
|---|---|---|
| `licenceKey` | (required) | Your licence key, `"DM1...."`. `licenseKey` works too. |
| `base` | `"/dm-scanner/"` | URL folder of the engine files. |
| `workers` | `"auto"` | Engine workers, 1 to 4. Auto: half the CPU cores, at most 3. |
| `maxSide` | `4096` | Larger images are scaled down to this longest side first. |

It rejects with a `DMLicenceError` when the key does not fit (see [Errors](#8-errors-and-troubleshooting)).
Create **one** scanner and reuse it. Each one loads its own copy of the engine.

### `scanner.readImage(source, { batch? }): Promise<ReadResult>`

Thorough read of one image. `ReadResult`: `{ results, width, height, ms }`.

### `scanner.startCamera(video, options)`

Opens the back camera into the `<video>` element (or uses a stream you already put in it) and
reads continuously. It resolves with `{ torch, width, height, label, deviceId }`.

| Option | Default | |
|---|---|---|
| `onCode(result)` | | Called once per distinct code text. |
| `onFrame(frame)` | | Called for every read frame: `{ results, width, height, ms, tracked, fps, workers }`. |
| `onError(error)` | | Camera or engine errors while running. |
| `repeatAfterMs` | never | Report a code again once it has been out of view this long. |
| `stopOnRead` | `false` | Stop after the first frame that reads a code. |
| `batch` | `false` | Read every code in view (several codes at once). |
| `resolution` | `[1920, 1080]` | Requested camera resolution. |
| `facingMode` | `"environment"` | Back camera. `"user"` for the front camera. |
| `lens` | `"main"` | `"main"`: the main 1x lens. Some phones open the ultra-wide 0.5x lens by default, and this switches away from it. `"default"`: the browser's choice. Or a `deviceId`. |
| `constraints` | | Full `getUserMedia` video constraints (override resolution / facingMode). |

### Other methods and properties

| | |
|---|---|
| `scanner.stopCamera()` | Stops the camera. |
| `scanner.setTorch(on)` | Torch on/off. Resolves `false` if the camera has no torch. |
| `scanner.destroy()` | Stops the camera and the workers. |
| `scanner.licence` | The accepted key: `{ id, to, domains, exp, days, host }`. |
| `scanner.scanning` | `true` while the camera is running. |
| `scanner.workers` | Number of workers that loaded the engine. |
| `DMScanner.listCameras()` | Back cameras `{ deviceId, label, main }[]` (labels appear after camera permission). |
| `quadToElement(quad, el)` | Corners in CSS pixels of the element. |
| `showGS(text)` | The text with GS separators shown as `<GS>`. |

### Result (`DMResult`)

| Field | |
|---|---|
| `text` | The decoded text. GS1 separators stay as `\x1d`. |
| `gs1` | `true` when the text has the GS1 marking-code shape (01 + GTIN, 21 + serial, ...). |
| `size` | Symbol size in modules, e.g. `36` for 36x36. |
| `quad` | Corners `[x0,y0, x1,y1, x2,y2, x3,y3]` in image / video pixels. Corner 0 is the corner of the L. |
| `score`, `attempt` | Diagnostics. |

## 8. Errors and troubleshooting

### Licence errors

`DMScanner.create()` rejects with an error whose `name` is `"DMLicenceError"`:

```ts
try {
  scanner = await DMScanner.create({ base, licenceKey });
} catch (e) {
  if (e.name === "DMLicenceError") showMessage(e.message);   // e.code says why
  else throw e;
}
```

| `e.code` | Meaning | What to do |
|---|---|---|
| `missing` | No key was given. | Pass `licenceKey`. Check that your env variable is set in this build. |
| `malformed` | The key is damaged or cut off. | Copy the whole line again (it starts with `DM1.`). |
| `signature` | The key is not genuine, or was edited. | Use the key exactly as you received it. |
| `domain` | The key is not for this host. `e.licence.host` shows the host the engine saw, `e.licence.domains` the key's hosts. | Use the key on its own domain, or ask for a key that includes this host (e.g. `localhost` for development). |
| `expired` | Past the expiry date (`e.licence.exp`). | Ask for a new key. |
| `version` | The key needs a newer SDK. | Update the SDK. |

If a key expires while a page is open, the next reads fail with an error that contains
`licence expired`.

For a new key or a renewal: [@xiidot1303](https://t.me/xiidot1303) on Telegram.

### Other problems

| Problem | Cause and fix |
|---|---|
| `cannot start worker .../worker.js` | The engine files are not at `base`. Open `<base>worker.js` in the browser: it must load, not give 404 or your app's HTML page. |
| `cannot fetch models/...` / `model rejected` | `assets/models/` was not copied, or your server returns an HTML page for `.bin` files. |
| WebAssembly / MIME error | Serve `.wasm` as `application/wasm` (see [Server settings](#server-settings)). |
| The camera does not start | The page must be on HTTPS (or `localhost`), and the user must allow the camera. On iOS the `<video>` needs `playsinline muted`. |
| The camera opens the ultra-wide (0.5x) lens | It is the default `lens: "main"` that switches lenses. Do not set `lens: "default"`. |
| Slow on an old phone | Use `workers: 1` or `2`, and keep `resolution` at 1920x1080 or lower. |

## 9. Updating

```sh
npm install github:sudo-uz/sudo-scan-web-sdk#v0.3.0      # the new tag
```

With the Vite plugin, the new engine files are used automatically. If you copied `assets/`, copy
them again. Browsers may keep the old engine files in cache. Serve `/dm-scanner/` with
`Cache-Control: no-cache`, or use a new folder for each version (`dmScanner({ path: "dm-scanner-0.3" })`
and the same name in `base`).

Your licence key keeps working after updates until its expiry date.

## 10. Terms

This SDK is proprietary software. It may be used only with a valid licence key, within the
limits of that key (host names and expiry date). See [LICENSE](LICENSE).

Licence keys, renewals and questions: **[@xiidot1303](https://t.me/xiidot1303) on Telegram**.

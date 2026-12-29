// React example: camera view with outlines + a photo button. Copy into your app and adapt.
//
//   <DMScannerView onCode={(r) => console.log(r.text)} />
import { useEffect, useRef, useState } from "react";
import { DMScanner, quadToElement, type DMResult, type FrameInfo } from "dm-scanner";

// One engine for the whole app (workers + models load once, ~2 MB).
let shared: Promise<DMScanner> | null = null;
function getScanner() {
  shared ??= DMScanner.create({ base: import.meta.env.BASE_URL + "dm-scanner/", licenceKey: import.meta.env.VITE_DM_LICENCE_KEY });
  return shared;
}

export function DMScannerView({ onCode }: { onCode: (r: DMResult) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [frame, setFrame] = useState<FrameInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const onCodeRef = useRef(onCode);
  onCodeRef.current = onCode;

  useEffect(() => {
    if (!running) return;
    let cancelled = false;
    let scanner: DMScanner | null = null;
    getScanner()
      .then((s) => {
        if (cancelled) return;
        scanner = s;
        return s.startCamera(videoRef.current!, {
          onCode: (r) => onCodeRef.current(r),
          onFrame: setFrame,
          repeatAfterMs: 3000,
        });
      })
      .catch((e) => !cancelled && setError(String(e.message || e)));
    return () => {
      cancelled = true;
      scanner?.stopCamera();
      setFrame(null);
    };
  }, [running]);

  async function readPhoto(file: File) {
    const s = await getScanner();
    const { results } = await s.readImage(file);
    results.forEach((r) => onCodeRef.current(r));
    if (!results.length) setError("No code found in the photo");
  }

  const video = videoRef.current;
  return (
    <div>
      <div style={{ position: "relative" }}>
        <video ref={videoRef} style={{ width: "100%", objectFit: "cover", aspectRatio: "3 / 4" }} />
        <svg style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }}>
          {video && frame?.results.map((r, i) => (
            <polygon key={i} points={quadToElement(r.quad, video).join(" ")}
              fill="none" stroke="#22c55e" strokeWidth={4} />
          ))}
        </svg>
      </div>
      <button onClick={() => { setError(null); setRunning((v) => !v); }}>{running ? "Stop" : "Scan"}</button>
      <label>
        Photo <input type="file" accept="image/*" capture="environment"
          onChange={(e) => e.target.files?.[0] && readPhoto(e.target.files[0])} />
      </label>
      {frame && <small>{frame.fps.toFixed(1)} frames/s{frame.tracked ? " · tracking" : ""}</small>}
      {error && <p style={{ color: "crimson" }}>{error}</p>}
    </div>
  );
}

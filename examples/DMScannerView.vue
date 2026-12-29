<!-- Vue 3 example: camera view with outlines + a photo button. Copy into your app and adapt.
     <DMScannerView @code="(r) => console.log(r.text)" /> -->
<script lang="ts">
import { DMScanner } from "dm-scanner";
// Module level (runs once): one engine for the whole app (workers + models load once, ~2 MB).
let shared: Promise<DMScanner> | null = null;
function getScanner() {
  shared ??= DMScanner.create({ base: import.meta.env.BASE_URL + "dm-scanner/", licenceKey: import.meta.env.VITE_DM_LICENCE_KEY });
  return shared;
}
</script>

<script setup lang="ts">
import { onBeforeUnmount, ref } from "vue";
import { quadToElement, type DMResult, type FrameInfo } from "dm-scanner";

const emit = defineEmits<{ code: [result: DMResult] }>();

const video = ref<HTMLVideoElement>();
const frame = ref<FrameInfo | null>(null);
const error = ref<string | null>(null);
const running = ref(false);

async function toggle() {
  error.value = null;
  const s = await getScanner();
  if (running.value) {
    s.stopCamera();
    running.value = false;
    frame.value = null;
    return;
  }
  running.value = true;
  try {
    await s.startCamera(video.value!, {
      onCode: (r) => emit("code", r),
      onFrame: (f) => (frame.value = f),
      repeatAfterMs: 3000,
    });
  } catch (e: any) {
    running.value = false;
    error.value = String(e.message || e);
  }
}

async function readPhoto(ev: Event) {
  const file = (ev.target as HTMLInputElement).files?.[0];
  if (!file) return;
  const { results } = await (await getScanner()).readImage(file);
  results.forEach((r) => emit("code", r));
  if (!results.length) error.value = "No code found in the photo";
}

onBeforeUnmount(async () => { if (running.value) (await getScanner()).stopCamera(); });
</script>

<template>
  <div>
    <div style="position: relative">
      <video ref="video" style="width: 100%; object-fit: cover; aspect-ratio: 3 / 4" />
      <svg style="position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none">
        <polygon v-for="(r, i) in (video && frame ? frame.results : [])" :key="i"
          :points="quadToElement(r.quad, video!).join(' ')" fill="none" stroke="#22c55e" stroke-width="4" />
      </svg>
    </div>
    <button @click="toggle">{{ running ? "Stop" : "Scan" }}</button>
    <label>Photo <input type="file" accept="image/*" capture="environment" @change="readPhoto" /></label>
    <small v-if="frame">{{ frame.fps.toFixed(1) }} frames/s{{ frame.tracked ? " · tracking" : "" }}</small>
    <p v-if="error" style="color: crimson">{{ error }}</p>
  </div>
</template>

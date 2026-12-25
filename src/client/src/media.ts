// Browser-side media conversion engine: Web Audio decode/render, WAV
// encoding, MediaRecorder realtime transcode, canvas frame capture.
// Everything runs locally; files never leave the device until the user
// explicitly saves an output into the archive.

export type Kind = "audio" | "video" | "image";

export function extOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function baseName(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

const AUDIO_EXTS = new Set(["mp3", "wav", "m4a", "aac", "ogg", "oga", "opus", "flac", "webm", "aiff", "aif", "amr", "wma", "caf"]);
const VIDEO_EXTS = new Set(["mp4", "mov", "webm", "mkv", "avi", "m4v", "3gp", "wmv", "flv", "mpg", "mpeg", "ts"]);

export function kindOf(file: File): "audio" | "video" | "unknown" {
  if (file.type.startsWith("audio/")) return "audio";
  if (file.type.startsWith("video/")) return "video";
  const ext = extOf(file.name);
  if (AUDIO_EXTS.has(ext)) return "audio";
  if (VIDEO_EXTS.has(ext)) return "video";
  return "unknown";
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function fmtTime(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec)) return "--:--";
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  return `${h > 0 ? `${h}:` : ""}${mm}:${String(r).padStart(2, "0")}`;
}

export function fmtTimePrecise(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, "0")}`;
}

// ---------- audio decode / render ----------

let sharedCtx: AudioContext | null = null;
function audioCtx(): AudioContext {
  if (!sharedCtx) sharedCtx = new AudioContext();
  return sharedCtx;
}

export async function decodeAudio(file: File): Promise<AudioBuffer> {
  const buf = await file.arrayBuffer();
  return audioCtx().decodeAudioData(buf);
}

export interface AudioSettings {
  sampleRate: number; // 0 = keep source
  channels: 0 | 1 | 2; // 0 = keep source
  trimStart: number;
  trimEnd: number; // 0 = to end
  fadeIn: number;
  fadeOut: number;
  gainDb: number;
  normalize: boolean;
  speed: number;
}

export const DEFAULT_AUDIO: AudioSettings = {
  sampleRate: 0,
  channels: 0,
  trimStart: 0,
  trimEnd: 0,
  fadeIn: 0,
  fadeOut: 0,
  gainDb: 0,
  normalize: false,
  speed: 1,
};

export function processedDuration(srcDuration: number, s: AudioSettings): number {
  const end = s.trimEnd > s.trimStart ? Math.min(s.trimEnd, srcDuration) : srcDuration;
  return Math.max(0.05, (end - s.trimStart) / s.speed);
}

/** Render trim/speed/fade/gain/normalize/channel/sample-rate into a new buffer. */
export async function renderAudio(src: AudioBuffer, s: AudioSettings): Promise<AudioBuffer> {
  const end = s.trimEnd > s.trimStart ? Math.min(s.trimEnd, src.duration) : src.duration;
  const clipLen = Math.max(0.05, end - s.trimStart);
  const rate = s.sampleRate > 0 ? s.sampleRate : src.sampleRate;
  const channels = s.channels > 0 ? s.channels : Math.min(2, src.numberOfChannels);
  const outLen = Math.ceil((clipLen / s.speed) * rate);
  const offline = new OfflineAudioContext(channels, outLen, rate);
  const source = offline.createBufferSource();
  source.buffer = src;
  source.playbackRate.value = s.speed;
  const gain = offline.createGain();
  const base = Math.pow(10, s.gainDb / 20);
  const outDur = clipLen / s.speed;
  const t0 = 0;
  if (s.fadeIn > 0) {
    gain.gain.setValueAtTime(0, t0);
    gain.gain.linearRampToValueAtTime(base, t0 + Math.min(s.fadeIn, outDur / 2));
  } else {
    gain.gain.setValueAtTime(base, t0);
  }
  if (s.fadeOut > 0) {
    const fo = Math.min(s.fadeOut, outDur / 2);
    gain.gain.setValueAtTime(base, Math.max(t0, outDur - fo));
    gain.gain.linearRampToValueAtTime(0, outDur);
  }
  source.connect(gain).connect(offline.destination);
  source.start(0, s.trimStart, clipLen);
  const rendered = await offline.startRendering();
  if (s.normalize) normalizeBuffer(rendered);
  return rendered;
}

function normalizeBuffer(buf: AudioBuffer): void {
  let peak = 0;
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const data = buf.getChannelData(c);
    for (let i = 0; i < data.length; i += 4) {
      const v = Math.abs(data[i] ?? 0);
      if (v > peak) peak = v;
    }
  }
  if (peak <= 0.001 || peak >= 0.99) return;
  const scale = 0.98 / peak;
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const data = buf.getChannelData(c);
    for (let i = 0; i < data.length; i++) data[i] = (data[i] ?? 0) * scale;
  }
}

/** Peaks for waveform drawing: max abs per bucket, mono mix. */
export function computePeaks(buf: AudioBuffer, buckets = 240): number[] {
  const peaks: number[] = [];
  const len = buf.length;
  const per = Math.max(1, Math.floor(len / buckets));
  const chans: Float32Array[] = [];
  for (let c = 0; c < Math.min(2, buf.numberOfChannels); c++) chans.push(buf.getChannelData(c));
  for (let b = 0; b < buckets; b++) {
    let peak = 0;
    const start = b * per;
    const step = Math.max(1, Math.floor(per / 64));
    for (let i = start; i < Math.min(len, start + per); i += step) {
      for (const ch of chans) {
        const v = Math.abs(ch[i] ?? 0);
        if (v > peak) peak = v;
      }
    }
    peaks.push(Math.min(1, peak));
  }
  return peaks;
}

// ---------- WAV encode ----------

export function encodeWav(buf: AudioBuffer): Blob {
  const channels = buf.numberOfChannels;
  const rate = buf.sampleRate;
  const frames = buf.length;
  const bytesPerSample = 2;
  const blockAlign = channels * bytesPerSample;
  const dataSize = frames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);
  const chans: Float32Array[] = [];
  for (let c = 0; c < channels; c++) chans.push(buf.getChannelData(c));
  let off = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++) {
      const sample = Math.max(-1, Math.min(1, chans[c]?.[i] ?? 0));
      view.setInt16(off, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      off += 2;
    }
  }
  return new Blob([buffer], { type: "audio/wav" });
}

// ---------- realtime transcode (MediaRecorder) ----------

export interface RecorderFormat {
  id: string;
  label: string;
  ext: string;
  mime: string;
  kind: "audio" | "video";
}

const CANDIDATES: Array<Omit<RecorderFormat, "mime"> & { mimes: string[] }> = [
  { id: "opus", label: "WebM / Opus 音频", ext: "webm", kind: "audio", mimes: ["audio/webm;codecs=opus", "audio/webm"] },
  { id: "m4a", label: "M4A / AAC 音频", ext: "m4a", kind: "audio", mimes: ["audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/aac"] },
  { id: "ogg", label: "OGG / Opus 音频", ext: "ogg", kind: "audio", mimes: ["audio/ogg;codecs=opus", "audio/ogg"] },
  { id: "webm-video", label: "WebM 视频", ext: "webm", kind: "video", mimes: ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"] },
  { id: "mp4-video", label: "MP4 视频", ext: "mp4", kind: "video", mimes: ["video/mp4;codecs=avc1,mp4a.40.2", "video/mp4"] },
];

export function supportedRecorderFormats(): RecorderFormat[] {
  if (typeof MediaRecorder === "undefined") return [];
  const out: RecorderFormat[] = [];
  for (const c of CANDIDATES) {
    const mime = c.mimes.find((m) => {
      try {
        return MediaRecorder.isTypeSupported(m);
      } catch {
        return false;
      }
    });
    if (mime) out.push({ id: c.id, label: c.label, ext: c.ext, kind: c.kind, mime });
  }
  return out;
}

export interface Progress {
  ratio: number; // 0..1
  label: string;
}

/** Play a rendered buffer into a MediaRecorder in real time. */
export async function recordAudioBuffer(
  buf: AudioBuffer,
  format: RecorderFormat,
  bitrateKbps: number,
  onProgress: (p: Progress) => void,
  signal: { cancelled: boolean },
): Promise<Blob> {
  const ctx = audioCtx();
  await ctx.resume().catch(() => undefined);
  const dest = ctx.createMediaStreamDestination();
  const source = ctx.createBufferSource();
  source.buffer = buf;
  source.connect(dest);
  const recorder = new MediaRecorder(dest.stream, {
    mimeType: format.mime,
    audioBitsPerSecond: bitrateKbps * 1000,
  });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };
  const done = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: format.mime.split(";")[0] }));
    recorder.onerror = () => reject(new Error("录制编码失败"));
  });
  const startedAt = performance.now();
  const timer = window.setInterval(() => {
    const ratio = Math.min(1, (performance.now() - startedAt) / 1000 / buf.duration);
    onProgress({ ratio, label: `实时转码中 ${Math.round(ratio * 100)}%` });
    if (signal.cancelled) {
      window.clearInterval(timer);
      try {
        source.stop();
      } catch {
        /* already stopped */
      }
      if (recorder.state !== "inactive") recorder.stop();
    }
  }, 200);
  recorder.start(250);
  source.start();
  source.onended = () => {
    window.clearInterval(timer);
    if (recorder.state !== "inactive") recorder.stop();
  };
  const blob = await done;
  if (signal.cancelled) throw new Error("已取消");
  return blob;
}

// ---------- video helpers ----------

export interface VideoMeta {
  duration: number;
  width: number;
  height: number;
}

export function probeVideo(url: string): Promise<VideoMeta> {
  return new Promise((resolve, reject) => {
    const v = document.createElement("video");
    v.preload = "metadata";
    v.muted = true;
    v.onloadedmetadata = () =>
      resolve({ duration: v.duration, width: v.videoWidth, height: v.videoHeight });
    v.onerror = () => reject(new Error("浏览器无法读取这个视频（编码可能不受支持）"));
    v.src = url;
  });
}

function seekVideo(v: HTMLVideoElement, time: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onSeeked = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error("视频定位失败"));
    };
    const cleanup = () => {
      v.removeEventListener("seeked", onSeeked);
      v.removeEventListener("error", onError);
    };
    v.addEventListener("seeked", onSeeked);
    v.addEventListener("error", onError);
    v.currentTime = Math.max(0, time);
  });
}

export async function captureFrame(
  url: string,
  time: number,
  format: "png" | "jpeg" | "webp",
  quality: number,
  maxWidth: number,
): Promise<{ blob: Blob; width: number; height: number }> {
  const v = document.createElement("video");
  v.muted = true;
  v.playsInline = true;
  v.preload = "auto";
  v.src = url;
  await new Promise<void>((resolve, reject) => {
    v.onloadeddata = () => resolve();
    v.onerror = () => reject(new Error("浏览器无法读取这个视频"));
  });
  await seekVideo(v, Math.min(time, Math.max(0, v.duration - 0.05)));
  const scale = maxWidth > 0 && v.videoWidth > maxWidth ? maxWidth / v.videoWidth : 1;
  const w = Math.max(2, Math.round(v.videoWidth * scale));
  const h = Math.max(2, Math.round(v.videoHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext("2d");
  if (!g) throw new Error("画布不可用");
  g.drawImage(v, 0, 0, w, h);
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, `image/${format}`, quality),
  );
  if (!blob) throw new Error("抽帧失败");
  return { blob, width: w, height: h };
}

/** 3x3 contact sheet of evenly spaced frames. */
export async function captureContactSheet(
  url: string,
  duration: number,
  format: "png" | "jpeg" | "webp",
  quality: number,
): Promise<{ blob: Blob; width: number; height: number }> {
  const v = document.createElement("video");
  v.muted = true;
  v.playsInline = true;
  v.preload = "auto";
  v.src = url;
  await new Promise<void>((resolve, reject) => {
    v.onloadeddata = () => resolve();
    v.onerror = () => reject(new Error("浏览器无法读取这个视频"));
  });
  const cols = 3;
  const rows = 3;
  const cellW = 480;
  const cellH = Math.max(2, Math.round((cellW * v.videoHeight) / Math.max(1, v.videoWidth)));
  const canvas = document.createElement("canvas");
  canvas.width = cellW * cols;
  canvas.height = cellH * rows;
  const g = canvas.getContext("2d");
  if (!g) throw new Error("画布不可用");
  g.fillStyle = "#101216";
  g.fillRect(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < cols * rows; i++) {
    const t = duration > 0 ? (duration * (i + 0.5)) / (cols * rows) : 0;
    await seekVideo(v, Math.min(t, Math.max(0, duration - 0.05)));
    const x = (i % cols) * cellW;
    const y = Math.floor(i / cols) * cellH;
    g.drawImage(v, x, y, cellW, cellH);
    g.fillStyle = "rgba(0,0,0,0.55)";
    g.fillRect(x + 8, y + cellH - 30, 64, 22);
    g.fillStyle = "#ffb224";
    g.font = "14px ui-monospace, monospace";
    g.fillText(fmtTime(t), x + 14, y + cellH - 14);
  }
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, `image/${format}`, quality),
  );
  if (!blob) throw new Error("拼图生成失败");
  return { blob, width: canvas.width, height: canvas.height };
}

export interface VideoSettings {
  targetHeight: number; // 0 = original
  bitrateMbps: number;
  mute: boolean;
  trimStart: number;
  trimEnd: number; // 0 = to end
}

/** Re-encode video via canvas + MediaRecorder in real time. */
export async function transcodeVideo(
  url: string,
  format: RecorderFormat,
  s: VideoSettings,
  onProgress: (p: Progress) => void,
  signal: { cancelled: boolean },
): Promise<{ blob: Blob; width: number; height: number; duration: number }> {
  const v = document.createElement("video");
  v.playsInline = true;
  v.preload = "auto";
  v.src = url;
  await new Promise<void>((resolve, reject) => {
    v.onloadeddata = () => resolve();
    v.onerror = () => reject(new Error("浏览器无法读取这个视频"));
  });
  const end = s.trimEnd > s.trimStart ? Math.min(s.trimEnd, v.duration) : v.duration;
  const clipLen = Math.max(0.1, end - s.trimStart);
  const scale = s.targetHeight > 0 && v.videoHeight > s.targetHeight ? s.targetHeight / v.videoHeight : 1;
  const w = Math.max(2, Math.round((v.videoWidth * scale) / 2) * 2);
  const h = Math.max(2, Math.round((v.videoHeight * scale) / 2) * 2);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext("2d");
  if (!g) throw new Error("画布不可用");

  const stream = canvas.captureStream(30);
  let audioCtxRef: AudioContext | null = null;
  if (!s.mute) {
    try {
      audioCtxRef = audioCtx();
      await audioCtxRef.resume().catch(() => undefined);
      const srcNode = audioCtxRef.createMediaElementSource(v);
      const dest = audioCtxRef.createMediaStreamDestination();
      srcNode.connect(dest);
      for (const track of dest.stream.getAudioTracks()) stream.addTrack(track);
    } catch {
      // No audio track available; continue video-only.
    }
  } else {
    v.muted = true;
  }

  const recorder = new MediaRecorder(stream, {
    mimeType: format.mime,
    videoBitsPerSecond: Math.round(s.bitrateMbps * 1_000_000),
    audioBitsPerSecond: 128_000,
  });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };
  const done = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: format.mime.split(";")[0] }));
    recorder.onerror = () => reject(new Error("视频编码失败"));
  });

  await seekVideo(v, s.trimStart);
  recorder.start(250);
  await v.play();

  await new Promise<void>((resolve) => {
    const tick = () => {
      if (signal.cancelled || v.currentTime >= end || v.ended) {
        resolve();
        return;
      }
      g.drawImage(v, 0, 0, w, h);
      const ratio = Math.min(1, (v.currentTime - s.trimStart) / clipLen);
      onProgress({ ratio, label: `实时转码中 ${Math.round(ratio * 100)}% · ${fmtTime(v.currentTime - s.trimStart)} / ${fmtTime(clipLen)}` });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  v.pause();
  if (recorder.state !== "inactive") recorder.stop();
  const blob = await done;
  if (signal.cancelled) throw new Error("已取消");
  return { blob, width: w, height: h, duration: clipLen };
}

// ---------- misc ----------

export async function blobToBase64(blob: Blob): Promise<string> {
  const { bytesToBase64 } = await import("@hatch/space-sdk/client");
  return bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

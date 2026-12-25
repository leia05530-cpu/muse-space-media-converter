import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

const FIELDS = actionFields<typeof Actions>();
import {
  baseName,
  blobToBase64,
  captureContactSheet,
  captureFrame,
  computePeaks,
  decodeAudio,
  downloadBlob,
  encodeWav,
  extOf,
  fmtBytes,
  fmtTime,
  fmtTimePrecise,
  kindOf,
  probeVideo,
  processedDuration,
  recordAudioBuffer,
  renderAudio,
  supportedRecorderFormats,
  transcodeVideo,
  DEFAULT_AUDIO,
  type AudioSettings,
  type Kind,
  type RecorderFormat,
} from "./media";

// ---------- tiny inline icons (stroke style) ----------
const ICON_PATHS: Record<string, ReactNode> = {
  upload: <><path d="M12 16V4m0 0 4 4m-4-4L8 8" /><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" /></>,
  music: <><path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" /></>,
  film: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4" /></>,
  image: <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="2" /><path d="m4 18 5-5 3 3 3-3 5 5" /></>,
  download: <><path d="M12 4v12m0 0 4-4m-4 4-4-4" /><path d="M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2" /></>,
  archive: <><rect x="3" y="4" width="18" height="5" rx="1" /><path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4" /></>,
  trash: <><path d="M4 7h16M9 7V4h6v3m-8 0 1 13h8l1-13" /></>,
  x: <path d="M6 6l12 12M18 6L6 18" />,
  check: <path d="m4 12.5 5 5L20 6.5" />,
  zap: <path d="M13 2 4 14h6l-1 8 9-12h-6l1-8z" />,
  scissors: <><circle cx="6" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M8.5 8.5 20 20M8.5 15.5 20 4" /></>,
  sliders: <><path d="M5 6h9M18 6h1M5 12h3M12 12h7M5 18h11M20 18h-1" /><circle cx="16" cy="6" r="2" /><circle cx="10" cy="12" r="2" /><circle cx="18" cy="18" r="2" /></>,
  layers: <><path d="m12 3 9 5-9 5-9-5 9-5z" /><path d="m3 13 9 5 9-5" /></>,
  refresh: <><path d="M20 12a8 8 0 1 1-2.3-5.6M20 3v5h-5" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></>,
  edit: <><path d="M4 20h4L19.5 8.5a2.1 2.1 0 0 0-3-3L5 17v3z" /><path d="m13.5 6.5 3 3" /></>,
};

function Icon({ name, size = 18 }: { name: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0">
      {ICON_PATHS[name]}
    </svg>
  );
}

// ---------- types ----------
interface Result {
  blob: Blob;
  url: string;
  name: string;
  format: string;
  kind: Kind;
  duration: number | null;
  width: number | null;
  height: number | null;
  settings: string;
}

interface Job {
  id: string;
  file: File;
  kind: "audio" | "video";
  url: string;
  duration: number | null;
  width: number | null;
  height: number | null;
  peaks: number[] | null;
  buffer: AudioBuffer | null;
  probeError: string | null;
  result: Result | null;
  savedId: number | null;
}

type TargetId = "wav" | "opus" | "m4a" | "ogg" | "png" | "jpeg" | "webp" | "sheet" | "webm-video" | "mp4-video";

interface Settings extends AudioSettings {
  bitrateKbps: number;
  frameTime: number;
  frameQuality: number;
  frameMaxWidth: number;
  videoHeight: number;
  videoBitrate: number;
  mute: boolean;
}

const DEFAULT_SETTINGS: Settings = {
  ...DEFAULT_AUDIO,
  bitrateKbps: 128,
  frameTime: 1,
  frameQuality: 0.9,
  frameMaxWidth: 0,
  videoHeight: 720,
  videoBitrate: 4,
  mute: false,
};

const ARCHIVE_CAP = 25 * 1024 * 1024;

type RecordRow = ApiResponse<typeof api, "listRecords">["records"][number];

export function App() {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<"convert" | "archive">("convert");
  const [jobs, setJobs] = useState<Job[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [target, setTarget] = useState<TargetId>("wav");
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [busy, setBusy] = useState<{ jobId: string; ratio: number; label: string } | null>(null);
  const [notice, setNotice] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const [previewTime, setPreviewTime] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const cancelRef = useRef({ cancelled: false });

  const recorderFormats = useMemo(() => supportedRecorderFormats(), []);
  const fmtById = useMemo(() => {
    const m = new Map<string, RecorderFormat>();
    for (const f of recorderFormats) m.set(f.id, f);
    return m;
  }, [recorderFormats]);

  const recordsQuery = useQuery({ queryKey: ["records"], queryFn: () => api.listRecords({ limit: 200 }) });
  const records = recordsQuery.data?.records ?? [];

  const selected = jobs.find((j) => j.id === selectedId) ?? jobs[0] ?? null;

  const targetsFor = (kind: "audio" | "video"): Array<{ id: TargetId; label: string; desc: string; realtime?: boolean }> => {
    const audioTargets: Array<{ id: TargetId; label: string; desc: string; realtime?: boolean }> = [
      { id: "wav", label: kind === "video" ? "提取音频 WAV" : "WAV", desc: "无损 PCM · 即时" },
    ];
    if (fmtById.has("opus")) audioTargets.push({ id: "opus", label: kind === "video" ? "提取音频 Opus" : "WebM / Opus", desc: "体积小 · 实时转码", realtime: true });
    if (fmtById.has("m4a")) audioTargets.push({ id: "m4a", label: kind === "video" ? "提取音频 M4A" : "M4A / AAC", desc: "苹果生态友好 · 实时", realtime: true });
    if (fmtById.has("ogg")) audioTargets.push({ id: "ogg", label: kind === "video" ? "提取音频 OGG" : "OGG / Opus", desc: "开源格式 · 实时", realtime: true });
    if (kind === "audio") return audioTargets;
    const videoTargets = [...audioTargets];
    videoTargets.push(
      { id: "jpeg", label: "抽帧 JPG", desc: "封面图 · 即时" },
      { id: "png", label: "抽帧 PNG", desc: "无损帧图 · 即时" },
      { id: "webp", label: "抽帧 WebP", desc: "小体积帧图 · 即时" },
      { id: "sheet", label: "九宫格预览图", desc: "3×3 拼图 · 即时" },
    );
    if (fmtById.has("webm-video")) videoTargets.push({ id: "webm-video", label: "转 WebM 视频", desc: "压缩/缩放 · 实时", realtime: true });
    if (fmtById.has("mp4-video")) videoTargets.push({ id: "mp4-video", label: "转 MP4 视频", desc: "通用兼容 · 实时", realtime: true });
    return videoTargets;
  };

  // Keep target valid for the selected file kind.
  useEffect(() => {
    if (!selected) return;
    const valid = targetsFor(selected.kind).map((t) => t.id);
    if (!valid.includes(target)) setTarget(selected.kind === "audio" ? "wav" : "jpeg");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id, selected?.kind]);

  const patchJob = (id: string, patch: Partial<Job>) =>
    setJobs((prev) => prev.map((j) => (j.id === id ? { ...j, ...patch } : j)));

  const patchSettings = (patch: Partial<Settings>) => setSettings((s) => ({ ...s, ...patch }));

  async function addFiles(files: FileList | File[]) {
    const list = Array.from(files);
    const accepted: Job[] = [];
    const skipped: string[] = [];
    for (const file of list) {
      const kind = kindOf(file);
      if (kind === "unknown") {
        skipped.push(file.name);
        continue;
      }
      accepted.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        kind,
        url: URL.createObjectURL(file),
        duration: null,
        width: null,
        height: null,
        peaks: null,
        buffer: null,
        probeError: null,
        result: null,
        savedId: null,
      });
    }
    if (skipped.length) setNotice(`已跳过不支持的文件：${skipped.join("、")}`);
    if (!accepted.length) return;
    setJobs((prev) => [...prev, ...accepted]);
    const first = accepted[0];
    if (first) setSelectedId(first.id);
    setNotice(`已加入 ${accepted.length} 个文件，正在读取信息…`);
    for (const job of accepted) {
      void probeJob(job);
    }
  }

  async function probeJob(job: Job) {
    try {
      if (job.kind === "video") {
        const meta = await probeVideo(job.url);
        patchJob(job.id, { duration: meta.duration, width: meta.width, height: meta.height });
        setSettings((s) => ({ ...s, frameTime: Math.min(1, Math.max(0, meta.duration / 2)) }));
        // Background-decode audio for waveform / extraction when size is sane.
        if (job.file.size < 80 * 1024 * 1024) {
          try {
            const buffer = await decodeAudio(job.file);
            patchJob(job.id, { buffer, peaks: computePeaks(buffer) });
          } catch {
            /* extraction will surface the error if attempted */
          }
        }
      } else {
        const buffer = await decodeAudio(job.file);
        patchJob(job.id, { buffer, duration: buffer.duration, peaks: computePeaks(buffer) });
      }
    } catch (e) {
      patchJob(job.id, { probeError: e instanceof Error ? e.message : "无法读取这个文件" });
    }
  }

  function removeJob(id: string) {
    setJobs((prev) => {
      const job = prev.find((j) => j.id === id);
      if (job) {
        URL.revokeObjectURL(job.url);
        if (job.result) URL.revokeObjectURL(job.result.url);
      }
      return prev.filter((j) => j.id !== id);
    });
    if (selectedId === id) setSelectedId(null);
  }

  const isAudioTarget = target === "wav" || target === "opus" || target === "m4a" || target === "ogg";
  const isFrameTarget = target === "png" || target === "jpeg" || target === "webp" || target === "sheet";
  const isVideoTarget = target === "webm-video" || target === "mp4-video";
  const isRealtime = target !== "wav" && !isFrameTarget;

  function settingsSummary(job: Job): string {
    const parts: string[] = [];
    if (isAudioTarget) {
      parts.push(settings.sampleRate ? `${settings.sampleRate / 1000}kHz` : "原采样率");
      parts.push(settings.channels === 1 ? "单声道" : settings.channels === 2 ? "立体声" : "原声道");
      if (target !== "wav") parts.push(`${settings.bitrateKbps}kbps`);
      if (settings.trimStart > 0 || settings.trimEnd > 0) parts.push(`裁剪 ${fmtTime(settings.trimStart)}–${settings.trimEnd > 0 ? fmtTime(settings.trimEnd) : "结尾"}`);
      if (settings.fadeIn > 0) parts.push(`淡入 ${settings.fadeIn}s`);
      if (settings.fadeOut > 0) parts.push(`淡出 ${settings.fadeOut}s`);
      if (settings.normalize) parts.push("响度归一");
      if (settings.gainDb !== 0) parts.push(`增益 ${settings.gainDb > 0 ? "+" : ""}${settings.gainDb}dB`);
      if (settings.speed !== 1) parts.push(`${settings.speed}× 速度`);
    } else if (isFrameTarget) {
      parts.push(target === "sheet" ? "九宫格拼图" : `第 ${fmtTimePrecise(settings.frameTime)} 帧`);
      if (target !== "png") parts.push(`质量 ${Math.round(settings.frameQuality * 100)}%`);
      if (settings.frameMaxWidth > 0) parts.push(`宽 ≤ ${settings.frameMaxWidth}px`);
    } else if (isVideoTarget) {
      parts.push(settings.videoHeight > 0 ? `${settings.videoHeight}p` : "原分辨率");
      parts.push(`${settings.videoBitrate}Mbps`);
      if (settings.mute) parts.push("静音");
      if (settings.trimStart > 0 || settings.trimEnd > 0) parts.push(`裁剪 ${fmtTime(settings.trimStart)}–${settings.trimEnd > 0 ? fmtTime(settings.trimEnd) : "结尾"}`);
    }
    void job;
    return parts.join(" · ");
  }

  async function convertJob(job: Job): Promise<Result> {
    const stem = baseName(job.file.name);
    const summary = settingsSummary(job);
    if (isAudioTarget) {
      let buffer = job.buffer;
      if (!buffer) {
        buffer = await decodeAudio(job.file);
        patchJob(job.id, { buffer, peaks: computePeaks(buffer), duration: job.duration ?? buffer.duration });
      }
      const rendered = await renderAudio(buffer, settings);
      if (target === "wav") {
        const blob = encodeWav(rendered);
        return { blob, url: URL.createObjectURL(blob), name: `${stem}.wav`, format: "WAV", kind: "audio", duration: rendered.duration, width: null, height: null, settings: summary };
      }
      const format = fmtById.get(target);
      if (!format) throw new Error("当前浏览器不支持这个输出格式");
      const blob = await recordAudioBuffer(
        rendered,
        format,
        settings.bitrateKbps,
        (p) => setBusy({ jobId: job.id, ratio: p.ratio, label: p.label }),
        cancelRef.current,
      );
      return { blob, url: URL.createObjectURL(blob), name: `${stem}.${format.ext}`, format: format.ext.toUpperCase(), kind: "audio", duration: rendered.duration, width: null, height: null, settings: summary };
    }
    if (target === "sheet") {
      const { blob, width, height } = await captureContactSheet(job.url, job.duration ?? 0, "jpeg", settings.frameQuality);
      return { blob, url: URL.createObjectURL(blob), name: `${stem}-九宫格.jpg`, format: "JPG", kind: "image", duration: null, width, height, settings: summary };
    }
    if (isFrameTarget) {
      const fmt = target as "png" | "jpeg" | "webp";
      const ext = fmt === "jpeg" ? "jpg" : fmt;
      const { blob, width, height } = await captureFrame(job.url, settings.frameTime, fmt, settings.frameQuality, settings.frameMaxWidth);
      return { blob, url: URL.createObjectURL(blob), name: `${stem}-封面.${ext}`, format: ext.toUpperCase(), kind: "image", duration: null, width, height, settings: summary };
    }
    // video transcode
    const format = fmtById.get(target);
    if (!format) throw new Error("当前浏览器不支持这个输出格式");
    const { blob, width, height, duration } = await transcodeVideo(
      job.url,
      format,
      { targetHeight: settings.videoHeight, bitrateMbps: settings.videoBitrate, mute: settings.mute, trimStart: settings.trimStart, trimEnd: settings.trimEnd },
      (p) => setBusy({ jobId: job.id, ratio: p.ratio, label: p.label }),
      cancelRef.current,
    );
    return { blob, url: URL.createObjectURL(blob), name: `${stem}.${format.ext}`, format: format.ext.toUpperCase(), kind: "video", duration, width, height, settings: summary };
  }

  async function runConvert(job: Job) {
    if (busy) return;
    cancelRef.current = { cancelled: false };
    setBusy({ jobId: job.id, ratio: 0, label: isRealtime ? "准备实时转码…" : "转换中…" });
    setNotice("");
    try {
      const result = await convertJob(job);
      if (job.result) URL.revokeObjectURL(job.result.url);
      patchJob(job.id, { result, savedId: null });
      setNotice(`转换完成：${result.name}（${fmtBytes(result.blob.size)}）`);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "转换失败");
    } finally {
      setBusy(null);
    }
  }

  async function runBatch() {
    if (busy || !isAudioTarget) return;
    const audioJobs = jobs.filter((j) => j.kind === "audio" && !j.probeError);
    cancelRef.current = { cancelled: false };
    let done = 0;
    for (const job of audioJobs) {
      if (cancelRef.current.cancelled) break;
      setBusy({ jobId: job.id, ratio: 0, label: `批量转换 ${done + 1}/${audioJobs.length}：${job.file.name}` });
      try {
        const result = await convertJob(job);
        if (job.result) URL.revokeObjectURL(job.result.url);
        patchJob(job.id, { result, savedId: null });
        done++;
      } catch (e) {
        setNotice(`${job.file.name}：${e instanceof Error ? e.message : "转换失败"}`);
        break;
      }
    }
    setBusy(null);
    if (done > 0) setNotice(`批量转换完成 ${done}/${audioJobs.length} 个，逐个点开即可下载或存档。`);
  }

  const saveMutation = useMutation({
    mutationFn: async (job: Job) => {
      if (!job.result) throw new Error("还没有转换结果");
      if (job.result.blob.size > ARCHIVE_CAP) throw new Error("文件超过 25MB 存档上限，请直接下载保存");
      const dataBase64 = await blobToBase64(job.result.blob);
      return api.saveRecord({
        title: job.result.name,
        sourceName: job.file.name,
        sourceFormat: (extOf(job.file.name) || job.file.type.split("/")[1] || "?").toUpperCase(),
        sourceSize: job.file.size,
        kind: job.result.kind,
        targetFormat: job.result.format,
        durationSec: job.result.duration,
        width: job.result.width,
        height: job.result.height,
        settings: job.result.settings,
        mime: job.result.blob.type || "application/octet-stream",
        dataBase64,
      });
    },
    onSuccess: (data, job) => {
      patchJob(job.id, { savedId: data.id });
      setNotice(`已存入档案库：${job.result?.name ?? ""}`);
      void queryClient.invalidateQueries({ queryKey: ["records"] });
    },
    onError: (e) => setNotice(e instanceof Error ? e.message : "存档失败"),
  });

  const presets: Array<{ label: string; kind: "audio" | "video" | "both"; apply: () => void }> = [
    {
      label: "播客发布",
      kind: "audio",
      apply: () => {
        setTarget(fmtById.has("m4a") ? "m4a" : fmtById.has("opus") ? "opus" : "wav");
        patchSettings({ bitrateKbps: 128, normalize: true, fadeIn: 0.5, fadeOut: 1, sampleRate: 44100, channels: 2 });
      },
    },
    {
      label: "语音转写素材",
      kind: "both",
      apply: () => {
        setTarget("wav");
        patchSettings({ sampleRate: 16000, channels: 1, normalize: true, fadeIn: 0, fadeOut: 0 });
      },
    },
    {
      label: "无损存档 WAV",
      kind: "both",
      apply: () => {
        setTarget("wav");
        patchSettings({ sampleRate: 0, channels: 0, normalize: false, gainDb: 0, speed: 1 });
      },
    },
    {
      label: "小体积分享",
      kind: "audio",
      apply: () => {
        setTarget(fmtById.has("opus") ? "opus" : "wav");
        patchSettings({ bitrateKbps: 64, channels: 1, sampleRate: 32000 });
      },
    },
    {
      label: "视频封面帧",
      kind: "video",
      apply: () => {
        setTarget("jpeg");
        patchSettings({ frameQuality: 0.92, frameMaxWidth: 0 });
      },
    },
    {
      label: "九宫格预览",
      kind: "video",
      apply: () => setTarget("sheet"),
    },
    {
      label: "社交短视频 720p",
      kind: "video",
      apply: () => {
        setTarget(fmtById.has("mp4-video") ? "mp4-video" : "webm-video");
        patchSettings({ videoHeight: 720, videoBitrate: 4, mute: false });
      },
    },
    {
      label: "极速压缩 480p",
      kind: "video",
      apply: () => {
        setTarget(fmtById.has("webm-video") ? "webm-video" : "mp4-video");
        patchSettings({ videoHeight: 480, videoBitrate: 1.5 });
      },
    },
  ];

  const audioJobCount = jobs.filter((j) => j.kind === "audio").length;
  const duration = selected?.duration ?? 0;

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-6xl px-4 pb-10 pt-3 sm:px-6">
        {/* tabs */}
        <div className="flex items-center gap-2" role="tablist" aria-label="功能切换">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "convert"}
            onClick={() => setTab("convert")}
            className={`flex items-center gap-2 rounded-full px-4 py-2 text-sm font-medium ${tab === "convert" ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface)] text-[var(--dim)] border border-[var(--border)]"}`}
          >
            <Icon name="sliders" size={16} /> 转换台
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "archive"}
            onClick={() => setTab("archive")}
            className={`flex items-center gap-2 rounded-full px-4 py-2 text-sm font-medium ${tab === "archive" ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface)] text-[var(--dim)] border border-[var(--border)]"}`}
          >
            <Icon name="archive" size={16} /> 档案库
            <span className="mono rounded-full bg-black/15 px-2 py-0.5 text-xs">{recordsQuery.data?.totalCount ?? 0}</span>
          </button>
          <span className="mono ml-auto hidden text-xs text-[var(--dim)] sm:block">
            本地转码 · 仅存档时上传保存
          </span>
        </div>

        {notice && (
          <p role="status" className="mt-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-sm">
            {notice}
          </p>
        )}

        {tab === "archive" ? (
          <ArchivePanel
            records={records}
            loading={recordsQuery.isPending}
            totalBytes={recordsQuery.data?.totalBytes ?? 0}
            onChanged={() => void queryClient.invalidateQueries({ queryKey: ["records"] })}
            setNotice={setNotice}
          />
        ) : (
          <>
            {/* dropzone */}
            <div
              role="button"
              tabIndex={0}
              aria-label="添加音频或视频文件"
              onClick={() => fileInputRef.current?.click()}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") fileInputRef.current?.click();
              }}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                void addFiles(e.dataTransfer.files);
              }}
              className={`mt-4 cursor-pointer rounded-2xl border-2 border-dashed px-4 py-7 text-center transition-colors ${dragOver ? "border-[var(--accent)] bg-[var(--accent-soft)]" : "border-[var(--border)] bg-[var(--surface)]"}`}
            >
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--on-accent)]">
                <Icon name="upload" size={22} />
              </div>
              <p className="mt-3 text-base font-medium">拖入或点选音频 / 视频文件</p>
              <p className="mt-1 text-sm text-[var(--dim)]">
                支持 MP3、WAV、M4A、AAC、OGG、FLAC、MP4、MOV、WebM 等浏览器可解码的格式，可多选批量加入
              </p>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept="audio/*,video/*,.mkv,.flac,.opus,.m4a,.mov"
                aria-label="选择文件"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) void addFiles(e.target.files);
                  e.target.value = "";
                }}
              />
            </div>

            {jobs.length === 0 ? (
              <SupportPanel recorderFormats={recorderFormats} />
            ) : (
              <>
                {/* queue */}
                <div className="mt-4 flex gap-2 overflow-x-auto pb-1" aria-label="文件队列">
                  {jobs.map((job) => {
                    const active = selected?.id === job.id;
                    return (
                      <div
                        key={job.id}
                        className={`flex min-w-[210px] max-w-[260px] items-center gap-2 rounded-xl border px-3 py-2 ${active ? "border-[var(--accent)] bg-[var(--accent-soft)]" : "border-[var(--border)] bg-[var(--surface)]"}`}
                      >
                        <button type="button" onClick={() => setSelectedId(job.id)} className="flex min-w-0 flex-1 items-center gap-2 text-left" aria-label={`选择 ${job.file.name}`}>
                          <span className={job.kind === "audio" ? "text-[var(--teal)]" : "text-[var(--accent)]"}>
                            <Icon name={job.kind === "audio" ? "music" : "film"} size={20} />
                          </span>
                          <span className="min-w-0">
                            <span className="block truncate text-sm font-medium">{job.file.name}</span>
                            <span className="mono block text-xs text-[var(--dim)]">
                              {(extOf(job.file.name) || "?").toUpperCase()} · {fmtBytes(job.file.size)} · {fmtTime(job.duration)}
                              {job.result ? " · 已转换" : ""}
                              {job.savedId ? " · 已存档" : ""}
                            </span>
                          </span>
                        </button>
                        <button type="button" aria-label={`移除 ${job.file.name}`} onClick={() => removeJob(job.id)} className="rounded-full p-1.5 text-[var(--dim)]">
                          <Icon name="x" size={15} />
                        </button>
                      </div>
                    );
                  })}
                </div>

                {selected && (
                  <div className="mt-4 grid gap-4 lg:grid-cols-[1.15fr_1fr]">
                    {/* stage */}
                    <section aria-label="预览" className="overflow-hidden rounded-2xl bg-[var(--stage)] text-[#eceef2]">
                      <div className="flex items-center gap-2 px-4 pt-3">
                        <span className="h-2.5 w-2.5 rounded-full bg-[var(--red)]" aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate text-sm font-medium">{selected.file.name}</span>
                        <span className="mono text-xs text-[#9aa3b2]">
                          {(extOf(selected.file.name) || "?").toUpperCase()} · {fmtBytes(selected.file.size)}
                          {selected.width ? ` · ${selected.width}×${selected.height}` : ""} · {fmtTime(selected.duration)}
                        </span>
                      </div>
                      {selected.probeError ? (
                        <p className="px-4 py-8 text-center text-sm text-[#ffb224]">{selected.probeError}。可换一个浏览器或先转成 MP4 / MP3 再试。</p>
                      ) : selected.kind === "video" ? (
                        <div className="px-4 pb-4 pt-3">
                          <video
                            key={selected.id}
                            ref={videoRef}
                            src={selected.url}
                            controls
                            playsInline
                            className="max-h-[340px] w-full rounded-xl bg-black object-contain"
                            onTimeUpdate={(e) => setPreviewTime(e.currentTarget.currentTime)}
                            aria-label="视频预览"
                          />
                          {selected.peaks && (
                            <Waveform
                              peaks={selected.peaks}
                              duration={duration}
                              trimStart={settings.trimStart}
                              trimEnd={settings.trimEnd}
                              playhead={previewTime}
                              onSeek={(t) => {
                                if (videoRef.current) videoRef.current.currentTime = t;
                                patchSettings({ frameTime: t });
                              }}
                            />
                          )}
                        </div>
                      ) : (
                        <div className="px-4 pb-4 pt-3">
                          {selected.peaks ? (
                            <Waveform
                              peaks={selected.peaks}
                              duration={duration}
                              trimStart={settings.trimStart}
                              trimEnd={settings.trimEnd}
                              playhead={previewTime}
                              onSeek={(t) => {
                                if (audioRef.current) audioRef.current.currentTime = t;
                              }}
                            />
                          ) : (
                            <p className="py-8 text-center text-sm text-[#9aa3b2]">正在解码波形…</p>
                          )}
                          <audio
                            key={selected.id}
                            ref={audioRef}
                            src={selected.url}
                            controls
                            className="mt-3 w-full"
                            onTimeUpdate={(e) => setPreviewTime(e.currentTarget.currentTime)}
                            aria-label="音频预览"
                          />
                          {selected.buffer && (
                            <p className="mono mt-2 text-xs text-[#9aa3b2]">
                              {selected.buffer.sampleRate / 1000} kHz · {selected.buffer.numberOfChannels === 1 ? "单声道" : "立体声"} · 当前 {fmtTimePrecise(previewTime)}
                            </p>
                          )}
                        </div>
                      )}

                      {/* result */}
                      {selected.result && (
                        <div className="border-t border-white/10 px-4 py-4">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="flex items-center gap-1.5 text-sm font-medium text-[#2dd4bf]">
                              <Icon name="check" size={16} /> {selected.result.name}
                            </span>
                            <span className="mono text-xs text-[#9aa3b2]">
                              {fmtBytes(selected.file.size)} → {fmtBytes(selected.result.blob.size)}
                              {selected.result.blob.size < selected.file.size
                                ? ` · 省 ${Math.round((1 - selected.result.blob.size / selected.file.size) * 100)}%`
                                : ""}
                              {selected.result.width ? ` · ${selected.result.width}×${selected.result.height}` : ""}
                              {selected.result.duration ? ` · ${fmtTime(selected.result.duration)}` : ""}
                            </span>
                          </div>
                          <p className="mt-1 text-xs text-[#9aa3b2]">{selected.result.settings}</p>
                          {selected.result.kind === "audio" && <audio src={selected.result.url} controls className="mt-3 w-full" aria-label="转换结果试听" />}
                          {selected.result.kind === "video" && <video src={selected.result.url} controls playsInline className="mt-3 max-h-[240px] w-full rounded-xl bg-black object-contain" aria-label="转换结果预览" />}
                          {selected.result.kind === "image" && <img src={selected.result.url} alt="转换结果图片" className="mt-3 max-h-[280px] w-full rounded-xl object-contain" />}
                          <div className="mt-3 flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() => selected.result && downloadBlob(selected.result.blob, selected.result.name)}
                              className="flex items-center gap-2 rounded-full bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)]"
                            >
                              <Icon name="download" size={16} /> 下载
                            </button>
                            <button
                              type="button"
                              disabled={saveMutation.isPending || selected.savedId != null}
                              onClick={() => saveMutation.mutate(selected)}
                              className="flex items-center gap-2 rounded-full border border-white/25 px-4 py-2 text-sm font-medium disabled:opacity-50"
                            >
                              <Icon name="archive" size={16} />
                              {selected.savedId ? "已存入档案库" : saveMutation.isPending ? "存档中…" : "存入档案库"}
                            </button>
                            {selected.result.blob.size > ARCHIVE_CAP && (
                              <span className="self-center text-xs text-[#ffb224]">超过 25MB，只能下载、不能存档</span>
                            )}
                          </div>
                          <p className="mt-2 text-xs text-[#9aa3b2]">转换在本机完成；点「存入档案库」才会把这个结果文件上传保存到空间。</p>
                        </div>
                      )}
                    </section>

                    {/* controls */}
                    <section aria-label="转换设置" className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
                      <div className="flex flex-wrap gap-1.5" aria-label="快捷预设">
                        {presets
                          .filter((p) => p.kind === "both" || p.kind === selected.kind)
                          .map((p) => (
                            <button
                              key={p.label}
                              type="button"
                              onClick={p.apply}
                              className="rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-3 py-1.5 text-xs font-medium"
                            >
                              {p.label}
                            </button>
                          ))}
                      </div>

                      <h2 className="mt-4 text-sm font-semibold">输出格式</h2>
                      <div className="mt-2 grid grid-cols-2 gap-2">
                        {targetsFor(selected.kind).map((t) => (
                          <button
                            key={t.id}
                            type="button"
                            aria-pressed={target === t.id}
                            onClick={() => setTarget(t.id)}
                            className={`rounded-xl border px-3 py-2.5 text-left ${target === t.id ? "border-[var(--accent)] bg-[var(--accent-soft)]" : "border-[var(--border)] bg-[var(--surface-2)]"}`}
                          >
                            <span className="block text-sm font-medium">{t.label}</span>
                            <span className="block text-xs text-[var(--dim)]">{t.desc}</span>
                          </button>
                        ))}
                      </div>

                      {isAudioTarget && (
                        <div className="mt-4 space-y-3">
                          <div className="grid grid-cols-2 gap-3">
                            <Field label="采样率">
                              <select aria-label="采样率" value={settings.sampleRate} onChange={(e) => patchSettings({ sampleRate: Number(e.target.value) })} className={selectCls}>
                                <option value={0}>保持原样</option>
                                <option value={16000}>16 kHz（转写）</option>
                                <option value={22050}>22.05 kHz</option>
                                <option value={32000}>32 kHz</option>
                                <option value={44100}>44.1 kHz（CD）</option>
                                <option value={48000}>48 kHz（视频）</option>
                              </select>
                            </Field>
                            <Field label="声道">
                              <select aria-label="声道" value={settings.channels} onChange={(e) => patchSettings({ channels: Number(e.target.value) as 0 | 1 | 2 })} className={selectCls}>
                                <option value={0}>保持原样</option>
                                <option value={1}>单声道</option>
                                <option value={2}>立体声</option>
                              </select>
                            </Field>
                            {target !== "wav" && (
                              <Field label="码率">
                                <select aria-label="码率" value={settings.bitrateKbps} onChange={(e) => patchSettings({ bitrateKbps: Number(e.target.value) })} className={selectCls}>
                                  {[32, 64, 96, 128, 192, 256, 320].map((b) => (
                                    <option key={b} value={b}>{b} kbps</option>
                                  ))}
                                </select>
                              </Field>
                            )}
                            <Field label="速度">
                              <select aria-label="速度" value={settings.speed} onChange={(e) => patchSettings({ speed: Number(e.target.value) })} className={selectCls}>
                                {[0.5, 0.75, 1, 1.25, 1.5, 2].map((v) => (
                                  <option key={v} value={v}>{v}×</option>
                                ))}
                              </select>
                            </Field>
                          </div>
                          <TrimControls
                            duration={duration}
                            start={settings.trimStart}
                            end={settings.trimEnd}
                            previewTime={previewTime}
                            onChange={(trimStart, trimEnd) => patchSettings({ trimStart, trimEnd })}
                          />
                          <div className="grid grid-cols-3 gap-3">
                            <Field label={`淡入 ${settings.fadeIn}s`}>
                              <input aria-label="淡入秒数" type="range" min={0} max={5} step={0.5} value={settings.fadeIn} onChange={(e) => patchSettings({ fadeIn: Number(e.target.value) })} className="w-full" />
                            </Field>
                            <Field label={`淡出 ${settings.fadeOut}s`}>
                              <input aria-label="淡出秒数" type="range" min={0} max={5} step={0.5} value={settings.fadeOut} onChange={(e) => patchSettings({ fadeOut: Number(e.target.value) })} className="w-full" />
                            </Field>
                            <Field label={`增益 ${settings.gainDb > 0 ? "+" : ""}${settings.gainDb}dB`}>
                              <input aria-label="增益" type="range" min={-12} max={12} step={1} value={settings.gainDb} onChange={(e) => patchSettings({ gainDb: Number(e.target.value) })} className="w-full" />
                            </Field>
                          </div>
                          <label className="flex cursor-pointer items-center gap-2 text-sm">
                            <input type="checkbox" checked={settings.normalize} onChange={(e) => patchSettings({ normalize: e.target.checked })} className="h-4 w-4" />
                            响度归一（把峰值拉到接近满格，适合录音偏小声时）
                          </label>
                          {duration > 0 && (
                            <p className="mono text-xs text-[var(--dim)]">
                              输出时长约 {fmtTime(processedDuration(duration, settings))}
                              {target === "wav" && selected.buffer
                                ? ` · 预估 ${fmtBytes(processedDuration(duration, settings) * (settings.sampleRate || selected.buffer.sampleRate) * (settings.channels || Math.min(2, selected.buffer.numberOfChannels)) * 2)}`
                                : target !== "wav"
                                  ? ` · 预估 ${fmtBytes((processedDuration(duration, settings) * settings.bitrateKbps * 1000) / 8)}`
                                  : ""}
                            </p>
                          )}
                        </div>
                      )}

                      {isFrameTarget && (
                        <div className="mt-4 space-y-3">
                          {target !== "sheet" && (
                            <>
                              <Field label={`抽帧时刻 ${fmtTimePrecise(settings.frameTime)} / ${fmtTime(duration)}`}>
                                <input
                                  aria-label="抽帧时刻"
                                  type="range"
                                  min={0}
                                  max={Math.max(0.1, duration)}
                                  step={0.1}
                                  value={Math.min(settings.frameTime, Math.max(0.1, duration))}
                                  onChange={(e) => {
                                    const t = Number(e.target.value);
                                    patchSettings({ frameTime: t });
                                    if (videoRef.current) videoRef.current.currentTime = t;
                                  }}
                                  className="w-full"
                                />
                              </Field>
                              <button
                                type="button"
                                onClick={() => patchSettings({ frameTime: previewTime })}
                                className="flex items-center gap-1.5 rounded-full border border-[var(--border)] px-3 py-1.5 text-xs font-medium"
                              >
                                <Icon name="clock" size={14} /> 用预览当前时刻（{fmtTimePrecise(previewTime)}）
                              </button>
                            </>
                          )}
                          <div className="grid grid-cols-2 gap-3">
                            {target !== "png" && (
                              <Field label={`图片质量 ${Math.round(settings.frameQuality * 100)}%`}>
                                <input aria-label="图片质量" type="range" min={0.4} max={1} step={0.02} value={settings.frameQuality} onChange={(e) => patchSettings({ frameQuality: Number(e.target.value) })} className="w-full" />
                              </Field>
                            )}
                            {target !== "sheet" && (
                              <Field label="最大宽度">
                                <select aria-label="最大宽度" value={settings.frameMaxWidth} onChange={(e) => patchSettings({ frameMaxWidth: Number(e.target.value) })} className={selectCls}>
                                  <option value={0}>原始尺寸</option>
                                  <option value={1920}>1920px</option>
                                  <option value={1280}>1280px</option>
                                  <option value={800}>800px</option>
                                </select>
                              </Field>
                            )}
                          </div>
                        </div>
                      )}

                      {isVideoTarget && (
                        <div className="mt-4 space-y-3">
                          <div className="grid grid-cols-2 gap-3">
                            <Field label="输出高度">
                              <select aria-label="输出高度" value={settings.videoHeight} onChange={(e) => patchSettings({ videoHeight: Number(e.target.value) })} className={selectCls}>
                                <option value={0}>原始分辨率</option>
                                <option value={1080}>1080p</option>
                                <option value={720}>720p</option>
                                <option value={480}>480p</option>
                                <option value={360}>360p</option>
                              </select>
                            </Field>
                            <Field label="视频码率">
                              <select aria-label="视频码率" value={settings.videoBitrate} onChange={(e) => patchSettings({ videoBitrate: Number(e.target.value) })} className={selectCls}>
                                {[1, 1.5, 2.5, 4, 6, 8, 12].map((b) => (
                                  <option key={b} value={b}>{b} Mbps</option>
                                ))}
                              </select>
                            </Field>
                          </div>
                          <TrimControls
                            duration={duration}
                            start={settings.trimStart}
                            end={settings.trimEnd}
                            previewTime={previewTime}
                            onChange={(trimStart, trimEnd) => patchSettings({ trimStart, trimEnd })}
                          />
                          <label className="flex cursor-pointer items-center gap-2 text-sm">
                            <input type="checkbox" checked={settings.mute} onChange={(e) => patchSettings({ mute: e.target.checked })} className="h-4 w-4" />
                            静音输出（去掉音轨）
                          </label>
                        </div>
                      )}

                      {isRealtime && (
                        <p className="mt-3 flex items-start gap-1.5 text-xs leading-5 text-[var(--dim)]">
                          <Icon name="clock" size={14} />
                          实时转码按播放速度进行（{fmtTime(duration)} 的文件约需同样时间），转换期间请保持本页打开、不要锁屏。
                        </p>
                      )}

                      {busy ? (
                        <div className="mt-4">
                          <div className="h-2.5 overflow-hidden rounded-full bg-[var(--surface-2)]" role="progressbar" aria-valuenow={Math.round(busy.ratio * 100)} aria-valuemin={0} aria-valuemax={100} aria-label="转换进度">
                            <div className="h-full rounded-full bg-[var(--accent)] transition-all" style={{ width: `${Math.max(3, busy.ratio * 100)}%` }} />
                          </div>
                          <div className="mt-2 flex items-center justify-between gap-2">
                            <span className="mono text-xs text-[var(--dim)]">{busy.label}</span>
                            <button
                              type="button"
                              onClick={() => {
                                cancelRef.current.cancelled = true;
                              }}
                              className="rounded-full border border-[var(--border)] px-3 py-1.5 text-xs font-medium text-[var(--red)]"
                            >
                              取消转换
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="mt-4 flex flex-wrap gap-2">
                          <button
                            type="button"
                            disabled={!!selected.probeError}
                            onClick={() => void runConvert(selected)}
                            className="flex flex-1 items-center justify-center gap-2 rounded-full bg-[var(--accent)] px-5 py-3 text-base font-semibold text-[var(--on-accent)] disabled:opacity-50"
                          >
                            <Icon name="zap" size={18} /> 开始转换
                          </button>
                          {isAudioTarget && audioJobCount > 1 && (
                            <button
                              type="button"
                              onClick={() => void runBatch()}
                              className="flex items-center gap-2 rounded-full border border-[var(--border)] px-4 py-3 text-sm font-medium"
                            >
                              <Icon name="layers" size={16} /> 批量转全部音频（{audioJobCount}）
                            </button>
                          )}
                        </div>
                      )}
                    </section>
                  </div>
                )}
              </>
            )}
          </>
        )}
      </main>
    </div>
  );
}

const selectCls =
  "w-full rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-2 text-sm text-[var(--text)]";

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-[var(--dim)]">{label}</span>
      {children}
    </label>
  );
}

function TrimControls({
  duration,
  start,
  end,
  previewTime,
  onChange,
}: {
  duration: number;
  start: number;
  end: number;
  previewTime: number;
  onChange: (start: number, end: number) => void;
}) {
  const effectiveEnd = end > start ? end : duration;
  return (
    <div className="rounded-xl bg-[var(--surface-2)] p-3">
      <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--dim)]">
        <Icon name="scissors" size={14} /> 裁剪范围
        <span className="mono ml-auto">
          {fmtTimePrecise(start)} – {fmtTimePrecise(effectiveEnd)}（{fmtTime(Math.max(0, effectiveEnd - start))}）
        </span>
      </div>
      <div className="mt-2 grid grid-cols-2 gap-3">
        <Field label="开始（秒）">
          <input
            aria-label="裁剪开始秒数"
            type="number"
            min={0}
            max={Math.max(0, duration)}
            step={0.1}
            value={Number(start.toFixed(1))}
            onChange={(e) => onChange(Math.max(0, Number(e.target.value) || 0), end)}
            className={selectCls}
          />
        </Field>
        <Field label="结束（秒，0=到结尾）">
          <input
            aria-label="裁剪结束秒数"
            type="number"
            min={0}
            max={Math.max(0, duration)}
            step={0.1}
            value={Number(end.toFixed(1))}
            onChange={(e) => onChange(start, Math.max(0, Number(e.target.value) || 0))}
            className={selectCls}
          />
        </Field>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <button type="button" onClick={() => onChange(previewTime, end)} className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs">
          当前时刻设为开始
        </button>
        <button type="button" onClick={() => onChange(start, previewTime)} className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs">
          当前时刻设为结束
        </button>
        {(start > 0 || end > 0) && (
          <button type="button" onClick={() => onChange(0, 0)} className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs">
            清除裁剪
          </button>
        )}
      </div>
    </div>
  );
}

function Waveform({
  peaks,
  duration,
  trimStart,
  trimEnd,
  playhead,
  onSeek,
}: {
  peaks: number[];
  duration: number;
  trimStart: number;
  trimEnd: number;
  playhead: number;
  onSeek: (t: number) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const g = canvas.getContext("2d");
    if (!g) return;
    g.scale(dpr, dpr);
    g.clearRect(0, 0, w, h);
    const end = trimEnd > trimStart ? trimEnd : duration;
    const barW = w / peaks.length;
    for (let i = 0; i < peaks.length; i++) {
      const t = duration > 0 ? (i / peaks.length) * duration : 0;
      const inTrim = t >= trimStart && t <= end;
      const peak = Math.max(0.04, peaks[i] ?? 0);
      const bh = peak * (h - 8);
      g.fillStyle = inTrim ? "#ffb224" : "rgba(154,163,178,0.4)";
      g.fillRect(i * barW + 0.5, (h - bh) / 2, Math.max(1, barW - 1.5), bh);
    }
    if (duration > 0 && playhead > 0) {
      const x = (playhead / duration) * w;
      g.fillStyle = "#2dd4bf";
      g.fillRect(x - 1, 0, 2, h);
    }
  }, [peaks, duration, trimStart, trimEnd, playhead]);

  return (
    <canvas
      ref={canvasRef}
      role="button"
      aria-label="波形图，点按定位播放"
      tabIndex={0}
      className="mt-3 h-[110px] w-full cursor-pointer rounded-xl bg-[var(--stage-2)]"
      onClick={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        const ratio = (e.clientX - rect.left) / rect.width;
        if (duration > 0) onSeek(ratio * duration);
      }}
    />
  );
}

function SupportPanel({ recorderFormats }: { recorderFormats: RecorderFormat[] }) {
  const audioOut = ["WAV（即时）", ...recorderFormats.filter((f) => f.kind === "audio").map((f) => f.label.replace(" 音频", ""))];
  const videoOut = [
    "抽帧 JPG / PNG / WebP",
    "九宫格预览图",
    ...recorderFormats.filter((f) => f.kind === "video").map((f) => f.label),
    "提取音轨",
  ];
  const cards = [
    { icon: "music", title: "音频转换", lines: ["输入：MP3、M4A、AAC、OGG、FLAC、WAV 等", `输出：${audioOut.join("、")}`, "裁剪、淡入淡出、响度归一、变速、采样率/声道调整"] },
    { icon: "film", title: "视频处理", lines: ["输入：MP4、MOV、WebM 等浏览器可播放的视频", `输出：${videoOut.join("、")}`, "压缩缩放、裁剪片段、静音、抽封面帧"] },
    { icon: "archive", title: "存档管理", lines: ["转换结果可存入档案库（单个 ≤ 25MB）", "随时预览、下载、改名、删除", "记录源文件与转换参数，方便追溯"] },
  ];
  return (
    <div className="mt-4 grid gap-3 sm:grid-cols-3">
      {cards.map((c) => (
        <section key={c.title} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="flex items-center gap-2 text-[var(--accent)]">
            <Icon name={c.icon} size={20} />
            <h2 className="text-base font-semibold text-[var(--text)]">{c.title}</h2>
          </div>
          <ul className="mt-2 space-y-1.5 text-sm leading-6 text-[var(--dim)]">
            {c.lines.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </section>
      ))}
      <p className="text-xs leading-5 text-[var(--dim)] sm:col-span-3">
        说明：WAV 与抽帧为即时转换；Opus / M4A / WebM / MP4 采用浏览器实时编码，耗时约等于文件时长。输出格式随浏览器能力自动检测，本机当前可用：{recorderFormats.map((f) => f.label).join("、") || "仅 WAV 与抽帧"}。MKV、AVI 等容器若浏览器无法解码将无法转换。
      </p>
    </div>
  );
}

function ArchivePanel({
  records,
  loading,
  totalBytes,
  onChanged,
  setNotice,
}: {
  records: RecordRow[];
  loading: boolean;
  totalBytes: number;
  onChanged: () => void;
  setNotice: (s: string) => void;
}) {
  const [filter, setFilter] = useState<"all" | Kind>("all");
  const [query, setQuery] = useState("");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  const renameMutation = useMutation({
    mutationFn: (args: { id: number; title: string }) => api.renameRecord(args),
    onSuccess: () => {
      setEditingId(null);
      onChanged();
    },
    onError: (e) => setNotice(e instanceof Error ? e.message : "改名失败"),
  });
  const deleteMutation = useMutation({
    mutationFn: (id: number) => api.deleteRecord({ id }),
    onSuccess: () => {
      setConfirmDeleteId(null);
      setNotice("已删除该存档");
      onChanged();
    },
    onError: (e) => setNotice(e instanceof Error ? e.message : "删除失败"),
  });

  const visible = records.filter(
    (r) =>
      (filter === "all" || r.kind === filter) &&
      (query.trim() === "" || r.title.toLowerCase().includes(query.trim().toLowerCase()) || r.sourceName.toLowerCase().includes(query.trim().toLowerCase())),
  );
  const counts = {
    audio: records.filter((r) => r.kind === "audio").length,
    video: records.filter((r) => r.kind === "video").length,
    image: records.filter((r) => r.kind === "image").length,
  };

  if (loading) return <p className="mt-8 text-center text-sm text-[var(--dim)]">正在读取档案库…</p>;

  return (
    <div className="mt-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: "存档总数", value: String(records.length) },
          { label: "占用空间", value: fmtBytes(totalBytes) },
          { label: "音频 / 视频", value: `${counts.audio} / ${counts.video}` },
          { label: "图片", value: String(counts.image) },
        ].map((s) => (
          <div key={s.label} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
            <p className="mono text-xl font-semibold">{s.value}</p>
            <p className="mt-0.5 text-xs text-[var(--dim)]">{s.label}</p>
          </div>
        ))}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {(
          [
            ["all", "全部"],
            ["audio", "音频"],
            ["video", "视频"],
            ["image", "图片"],
          ] as Array<["all" | Kind, string]>
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={filter === value}
            onClick={() => setFilter(value)}
            className={`rounded-full px-3.5 py-1.5 text-sm font-medium ${filter === value ? "bg-[var(--accent)] text-[var(--on-accent)]" : "border border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"}`}
          >
            {label}
          </button>
        ))}
        <label className="relative ml-auto w-full sm:w-56">
          <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--dim)]">
            <Icon name="search" size={15} />
          </span>
          <input
            aria-label="搜索存档"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索文件名…"
            className="w-full rounded-full border border-[var(--border)] bg-[var(--surface)] py-2 pl-9 pr-3 text-sm"
          />
        </label>
      </div>

      {visible.length === 0 ? (
        <div className="mt-6 rounded-2xl border border-dashed border-[var(--border)] bg-[var(--surface)] px-4 py-12 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[var(--surface-2)] text-[var(--dim)]">
            <Icon name="archive" size={22} />
          </div>
          <p className="mt-3 font-medium">{records.length === 0 ? "档案库还是空的" : "没有符合条件的存档"}</p>
          <p className="mt-1 text-sm text-[var(--dim)]">
            {records.length === 0 ? "在转换台转好文件后，点「存入档案库」就会出现在这里。" : "换个筛选或搜索词试试。"}
          </p>
        </div>
      ) : (
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {visible.map((r) => (
            <article key={r.id} className="overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
              <div className="bg-[var(--stage)] px-3 py-3">
                {r.kind === "image" && <img src={r.url} alt={r.title} className="h-36 w-full rounded-lg object-cover" loading="lazy" />}
                {r.kind === "video" && <video src={r.url} controls playsInline preload="metadata" className="h-36 w-full rounded-lg bg-black object-contain" aria-label={`预览 ${r.title}`} />}
                {r.kind === "audio" && (
                  <div className="flex h-36 flex-col items-center justify-center gap-3 text-[#eceef2]">
                    <span className="flex h-12 w-12 items-center justify-center rounded-full bg-white/10 text-[var(--teal)]">
                      <Icon name="music" size={24} />
                    </span>
                    <audio src={r.url} controls className="w-full" aria-label={`试听 ${r.title}`} />
                  </div>
                )}
              </div>
              <div className="p-3.5">
                {editingId === r.id ? (
                  <form
                    className="flex gap-1.5"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!editTitle.trim()) {
                        setNotice("文件名不能为空");
                        return;
                      }
                      renameMutation.mutate({ id: r.id, title: editTitle.trim() });
                    }}
                  >
                    <input {...FIELDS.renameRecord.title} aria-label="新文件名" value={editTitle} onChange={(e) => setEditTitle(e.target.value)} className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5 text-sm" autoFocus />
                    <button type="submit" className="rounded-lg bg-[var(--accent)] px-3 text-sm font-medium text-[var(--on-accent)]">保存</button>
                    <button type="button" onClick={() => setEditingId(null)} className="rounded-lg border border-[var(--border)] px-2.5 text-sm">取消</button>
                  </form>
                ) : (
                  <h3 className="truncate text-sm font-semibold" title={r.title}>{r.title}</h3>
                )}
                <p className="mono mt-1 text-xs leading-5 text-[var(--dim)]">
                  {r.sourceFormat} → {r.targetFormat} · {fmtBytes(r.outputSize)}
                  {r.durationSec ? ` · ${fmtTime(r.durationSec)}` : ""}
                  {r.width ? ` · ${r.width}×${r.height}` : ""}
                </p>
                <p className="truncate text-xs leading-5 text-[var(--dim)]" title={r.sourceName}>
                  源文件：{r.sourceName}（{fmtBytes(r.sourceSize)}）
                </p>
                {r.settings && <p className="truncate text-xs leading-5 text-[var(--dim)]" title={r.settings}>{r.settings}</p>}
                <p className="text-xs leading-5 text-[var(--dim)]">
                  {new Date(r.createdAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })} 存档
                </p>
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  <a
                    href={r.url}
                    download={r.title}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-3.5 py-1.5 text-sm font-semibold text-[var(--on-accent)]"
                    aria-label={`下载 ${r.title}`}
                  >
                    <Icon name="download" size={15} /> 下载
                  </a>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingId(r.id);
                      setEditTitle(r.title);
                    }}
                    className="flex items-center gap-1.5 rounded-full border border-[var(--border)] px-3 py-1.5 text-sm"
                    aria-label={`改名 ${r.title}`}
                  >
                    <Icon name="edit" size={14} /> 改名
                  </button>
                  {confirmDeleteId === r.id ? (
                    <>
                      <button
                        type="button"
                        disabled={deleteMutation.isPending}
                        onClick={() => deleteMutation.mutate(r.id)}
                        className="rounded-full bg-[var(--red)] px-3 py-1.5 text-sm font-medium text-white"
                      >
                        确认删除
                      </button>
                      <button type="button" onClick={() => setConfirmDeleteId(null)} className="rounded-full border border-[var(--border)] px-3 py-1.5 text-sm">
                        取消
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(r.id)}
                      className="flex items-center gap-1.5 rounded-full border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--red)]"
                      aria-label={`删除 ${r.title}`}
                    >
                      <Icon name="trash" size={14} /> 删除
                    </button>
                  )}
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

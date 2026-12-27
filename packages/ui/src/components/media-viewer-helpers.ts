import { formatTimecode, type MediaTimecodeAnnotation, type VellumLocale } from "@vellum/core";
import { css, html, type TemplateResult } from "lit";

export const MARKER_COLORS = ["#38bdf8", "#f59e0b", "#4ade80", "#a78bfa", "#f472b6"] as const;

export interface CaptureDimensions {
  width: number;
  height: number;
}

export interface MediaFrameCaptureDetail {
  dataUrl: string;
  timecodeSec: number;
  width: number;
  height: number;
  isPlaceholder: boolean;
}

export interface MediaViewerLabels {
  unknownDuration: string;
  errorAborted: string;
  errorNetwork: string;
  errorDecode: string;
  errorUnsupported: string;
  errorUnknown: string;
  noteSeekHint: string;
}

const LABELS_EN: MediaViewerLabels = {
  unknownDuration: "--:--.-",
  errorAborted: "Media loading was aborted. Check the source and try again.",
  errorNetwork: "Network error occurred while loading this media file.",
  errorDecode: "Unable to decode this media file. Frame capture and timecode notes are disabled.",
  errorUnsupported:
    "This media format is unsupported or corrupted. Frame capture and timecode notes are disabled.",
  errorUnknown: "Failed to load this media file. Frame capture and timecode notes are disabled.",
  noteSeekHint: "Seek to timecode",
};

const LABELS_KO: MediaViewerLabels = {
  unknownDuration: "--:--.-",
  errorAborted: "미디어 불러오기가 중단되었습니다. 원본 파일을 확인한 뒤 다시 시도하세요.",
  errorNetwork: "미디어 파일을 불러오는 중 네트워크 오류가 발생했습니다.",
  errorDecode: "미디어 파일을 디코딩할 수 없습니다. 프레임 캡처와 시점 메모 등록이 제한됩니다.",
  errorUnsupported:
    "지원하지 않거나 손상된 미디어 형식입니다. 프레임 캡처와 시점 메모 등록이 제한됩니다.",
  errorUnknown: "미디어 파일을 열 수 없습니다. 프레임 캡처와 시점 메모 등록이 제한됩니다.",
  noteSeekHint: "해당 시점으로 이동",
};

export function getMediaViewerLabels(locale: VellumLocale): MediaViewerLabels {
  return locale === "ko" ? LABELS_KO : LABELS_EN;
}

/** Maps `HTMLMediaElement.error.code` (1..4) to a localized user-facing message (#1622). */
export function resolveMediaErrorMessage(
  errorCode: number | undefined,
  locale: VellumLocale,
): string {
  const labels = getMediaViewerLabels(locale);
  switch (errorCode) {
    case 1:
      return labels.errorAborted;
    case 2:
      return labels.errorNetwork;
    case 3:
      return labels.errorDecode;
    case 4:
      return labels.errorUnsupported;
    default:
      return labels.errorUnknown;
  }
}

/**
 * Computes aspect-ratio-preserving canvas dimensions from native video size (#1371).
 * Keeps native resolution up to `maxDimension` and scales proportionally only when larger.
 */
export function computeCaptureDimensions(
  videoWidth: number,
  videoHeight: number,
  maxDimension = 4096,
): CaptureDimensions | null {
  if (
    !Number.isFinite(videoWidth) ||
    !Number.isFinite(videoHeight) ||
    videoWidth <= 0 ||
    videoHeight <= 0
  ) {
    return null;
  }
  const safeMax = Math.max(1, maxDimension);
  const longest = Math.max(videoWidth, videoHeight);
  if (longest <= safeMax) {
    return { width: Math.round(videoWidth), height: Math.round(videoHeight) };
  }
  const scale = safeMax / longest;
  return {
    width: Math.max(1, Math.round(videoWidth * scale)),
    height: Math.max(1, Math.round(videoHeight * scale)),
  };
}

/** Renders a compact audio/video placeholder or aspect-preserved frame capture (#1371, #1622). */
export function captureMediaFrameCanvas(options: {
  video: HTMLVideoElement | null;
  hasSrc: boolean;
  mediaType: "video" | "audio";
  currentTime: number;
}): MediaFrameCaptureDetail | null {
  if (typeof document === "undefined") return null;
  const { video, hasSrc, mediaType, currentTime } = options;
  const videoDims =
    mediaType === "video" && video !== null && video.readyState >= 2
      ? computeCaptureDimensions(video.videoWidth, video.videoHeight)
      : null;
  if (hasSrc && mediaType === "video" && !videoDims) return null;

  const dims = videoDims ?? { width: 320, height: 180 };
  const canvas = document.createElement("canvas");
  canvas.width = dims.width;
  canvas.height = dims.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const isPlaceholder = videoDims === null;
  if (videoDims && video) {
    ctx.drawImage(video, 0, 0, dims.width, dims.height);
  } else {
    ctx.fillStyle = "#0f172a";
    ctx.fillRect(0, 0, dims.width, dims.height);
    ctx.fillStyle = "#38bdf8";
    ctx.font = "bold 18px monospace";
    ctx.fillText(`SNAPSHOT ${formatTimecode(currentTime)}`, 44, 88);
    ctx.fillStyle = "#94a3b8";
    ctx.font = "12px system-ui, sans-serif";
    ctx.fillText(`${mediaType.toUpperCase()} Review Frame`, 88, 114);
  }
  return {
    dataUrl: canvas.toDataURL("image/png"),
    timecodeSec: currentTime,
    width: dims.width,
    height: dims.height,
    isPlaceholder,
  };
}

export function renderMediaNoteRows(options: {
  annotations: readonly MediaTimecodeAnnotation[];
  noteSeekHint: string;
  onSeek: (startSec: number) => void;
  onKeyDown: (e: KeyboardEvent, startSec: number) => void;
}): TemplateResult[] {
  return options.annotations.map((ann, idx) => {
    const color = MARKER_COLORS[idx % MARKER_COLORS.length] ?? "#38bdf8";
    const label = `${formatTimecode(ann.startSec)} ${ann.author}: ${ann.content} (${options.noteSeekHint})`;
    return html`
      <div
        class="note-row"
        role="button"
        tabindex="0"
        aria-label=${label}
        style="border-left-color:${color};"
        @click=${() => options.onSeek(ann.startSec)}
        @keydown=${(e: KeyboardEvent) => options.onKeyDown(e, ann.startSec)}
      >
        <b style="font-family:monospace;color:#38bdf8;">${formatTimecode(ann.startSec)}</b>
        <b> ${ann.author}</b>: ${ann.content}
        <div style="margin-top:2px;">
          ${ann.mentions.map((m) => html`<span class="mention">@${m}</span>`)}
        </div>
      </div>
    `;
  });
}

export const mediaViewerExtraStyles = css`
  .media-error {
    margin: 0 12px;
    padding: 10px 12px;
    border: 1px solid #f87171;
    border-radius: 6px;
    background: rgba(127, 29, 29, 0.35);
    color: #fecaca;
    font-size: 12px;
    line-height: 1.45;
    text-align: center;
  }
  .media-error--inline {
    margin: 0 0 8px;
  }
  video[hidden] {
    display: none;
  }
  button:disabled,
  input[type="range"]:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .note-row {
    cursor: pointer;
  }
  .note-row:hover {
    background: #172554;
  }
  .note-row:focus-visible {
    outline: 2px solid #38bdf8;
    outline-offset: 2px;
    background: #172554;
  }
`;

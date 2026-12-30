import {
  exportMediaTimestampsJson,
  formatTimecode,
  getMessages,
  type MediaTimecodeAnnotation,
  type VellumLocale,
} from "@vellum-sdk/core";
import { html, LitElement, type TemplateResult } from "lit";
import { HotkeyRegistry } from "../controllers/hotkey-manager.js";
import { mediaViewerStyles } from "../styles/media-viewer-styles.js";
import { touchTargetStyles } from "../styles/touch-target-styles.js";
import {
  captureMediaFrameCanvas,
  computeCaptureDimensions,
  getMediaViewerLabels,
  MARKER_COLORS,
  mediaViewerExtraStyles,
  renderMediaNoteRows,
  resolveMediaErrorMessage,
} from "./media-viewer-helpers.js";

export class VellumMediaViewerElement extends LitElement {
  static properties = {
    src: { type: String },
    mediaType: { type: String },
    duration: { type: Number },
    currentTime: { type: Number },
    playing: { type: Boolean },
    pauseOnHiddenTab: { type: Boolean, attribute: "pause-on-hidden-tab" },
    annotations: { attribute: false },
    waveformPeaks: { attribute: false },
    locale: { type: String },
    draftNote: { state: true },
    mediaError: { state: true },
    frameReady: { state: true },
  };

  static styles = [mediaViewerStyles, mediaViewerExtraStyles, touchTargetStyles];

  src = "";
  mediaType: "video" | "audio" = "video";
  duration = 60;
  currentTime = 0;
  playing = false;
  /**
   * Opt-in (default `false`): pauses playback when `document.visibilityState === "hidden"`
   * (switching tabs, minimizing, or locking the screen) while keeping `currentTime` and review
   * notes intact (#1239). Remains paused on return until the user manually resumes. Unlike
   * `window` `blur`, mere window focus moves (e.g., DevTools or side-by-side windows) do not pause.
   */
  pauseOnHiddenTab = false;
  annotations: MediaTimecodeAnnotation[] = [];
  waveformPeaks: number[] = [];
  locale: VellumLocale = "en";
  private draftNote = "";
  private mediaError: string | null = null;
  private frameReady = false;
  private visibilityListening = false;
  private readonly draftNotesBySrc = new Map<string, string>();
  readonly hotkeys = new HotkeyRegistry();

  private readonly handleVisibilityChange = (): void => {
    if (!this.pauseOnHiddenTab || typeof document === "undefined") return;
    if (document.visibilityState !== "hidden") return;
    this.pauseForHiddenTab();
  };

  constructor() {
    super();
    this.hotkeys.register("play-pause", "space", () => this.togglePlay());
    this.hotkeys.register("seek-back", "arrowleft", () => this.seekTo(this.currentTime - 5));
    this.hotkeys.register("seek-forward", "arrowright", () => this.seekTo(this.currentTime + 5));
    this.hotkeys.register("capture-frame", "s", () => this.captureFrameSnapshot(), "captureFrame");
  }

  private getMediaEl(): HTMLMediaElement | null {
    return (this.shadowRoot?.querySelector("video, audio") as HTMLMediaElement | null) ?? null;
  }

  private hasValidDuration(): boolean {
    if (Number.isFinite(this.duration) && this.duration > 0) return true;
    const media = this.getMediaEl();
    if (media && Number.isFinite(media.duration) && media.duration > 0) {
      this.duration = media.duration;
      return true;
    }
    return false;
  }

  private isVideoFrameReady(): boolean {
    const video = this.shadowRoot?.querySelector("video") as HTMLVideoElement | null;
    if (!video || video.readyState < 2) return false;
    return computeCaptureDimensions(video.videoWidth, video.videoHeight) !== null;
  }

  private canAddNote(): boolean {
    return !this.src || (!this.mediaError && this.hasValidDuration());
  }

  private canCaptureFrame(): boolean {
    if (!this.src) return true;
    if (this.mediaError || !this.hasValidDuration()) return false;
    return this.mediaType !== "video" || this.frameReady || this.isVideoFrameReady();
  }

  private applyMediaError(errorCode?: number): void {
    const message = resolveMediaErrorMessage(errorCode, this.locale);
    this.mediaError = message;
    this.playing = false;
    this.frameReady = false;
    this.duration = 0;
    this.currentTime = 0;
    this.dispatchEvent(
      new CustomEvent("vellum-media-error", {
        detail: { code: errorCode ?? 0, message, src: this.src },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private pauseForHiddenTab(): void {
    const media = this.getMediaEl();
    if (!this.playing && !(media && !media.paused && !media.ended)) return;
    media?.pause?.();
    this.playing = false;
    this.dispatchEvent(
      new CustomEvent("vellum-media-toggle", {
        detail: { playing: false, currentTime: this.currentTime, reason: "visibility-hidden" },
        bubbles: true,
        composed: true,
      }),
    );
  }

  /** Exports selected review notes as a non-restorable timestamp-only JSON summary (#1200). */
  exportTimestampSummaryJson(selectedIds?: readonly string[]): string {
    return exportMediaTimestampsJson(this.annotations, selectedIds);
  }

  togglePlay(): void {
    if (this.src && this.mediaError) {
      this.playing = false;
      return;
    }
    const media = this.getMediaEl();
    if (media && this.src) {
      if (media.paused) {
        this.playing = true;
        void Promise.resolve(media.play?.()).catch(() => {
          this.playing = false;
          if (media.error) this.applyMediaError(media.error.code);
        });
      } else {
        media.pause?.();
        this.playing = false;
      }
    } else {
      this.playing = !this.playing;
    }
    this.dispatchEvent(
      new CustomEvent("vellum-media-toggle", {
        detail: { playing: this.playing, currentTime: this.currentTime },
        bubbles: true,
        composed: true,
      }),
    );
  }

  seekTo(seconds: number): void {
    const validDur = this.hasValidDuration();
    if (this.src && (!validDur || this.mediaError)) {
      this.currentTime = 0;
      return;
    }
    const upper = validDur ? this.duration : 0;
    const safe = Number.isFinite(seconds) ? Math.max(0, Math.min(upper, seconds)) : 0;
    this.currentTime = safe;
    const media = this.getMediaEl();
    if (media && this.src) media.currentTime = safe;
    this.dispatchEvent(
      new CustomEvent("vellum-media-seek", {
        detail: { currentTime: safe },
        bubbles: true,
        composed: true,
      }),
    );
  }

  /** Captures the current video frame preserving native aspect ratio (#1371, #1622). */
  captureFrameSnapshot(): string | null {
    if (!this.canCaptureFrame()) return null;
    const video = (this.shadowRoot?.querySelector("video") as HTMLVideoElement | null) ?? null;
    const detail = captureMediaFrameCanvas({
      video,
      hasSrc: Boolean(this.src),
      mediaType: this.mediaType,
      currentTime: this.currentTime,
    });
    if (!detail) return null;
    this.dispatchEvent(
      new CustomEvent("vellum-frame-captured", { detail, bubbles: true, composed: true }),
    );
    return detail.dataUrl;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    if (!this.visibilityListening && typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.handleVisibilityChange);
      this.visibilityListening = true;
    }
  }

  override disconnectedCallback(): void {
    if (this.visibilityListening && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.handleVisibilityChange);
      this.visibilityListening = false;
    }
    this.stopPlayback();
    super.disconnectedCallback();
  }

  override willUpdate(changed: Map<PropertyKey, unknown>): void {
    if (!changed.has("src")) return;
    const prevSrc = changed.get("src");
    if (prevSrc === undefined) return;
    if (typeof prevSrc === "string") this.draftNotesBySrc.set(prevSrc, this.draftNote);
    this.stopPlayback();
    // Reset clock/duration, readiness/error state, and isolate unsent drafts (#1308, #1622).
    this.currentTime = 0;
    this.duration = 0;
    this.mediaError = null;
    this.frameReady = false;
    this.draftNote = this.draftNotesBySrc.get(this.src) ?? "";
  }

  stopPlayback(): void {
    const media = this.getMediaEl();
    if (media) {
      media.pause?.();
      try {
        media.currentTime = 0;
      } catch {
        // Ignore media elements not yet initialized.
      }
    }
    this.playing = false;
  }

  override updated(): void {
    const canvas = this.shadowRoot?.querySelector("canvas.wave") as HTMLCanvasElement | null;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const { width: w, height: h } = canvas;
    ctx.clearRect(0, 0, w, h);
    if (this.waveformPeaks.length === 0) {
      // Never fabricate fake audio peaks when no waveform data is provided (#803).
      ctx.strokeStyle = "#475569";
      ctx.beginPath();
      ctx.moveTo(0, h / 2);
      ctx.lineTo(w, h / 2);
      ctx.stroke();
      ctx.fillStyle = "#64748b";
      ctx.font = "11px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(
        getMessages(this.locale).ui.mediaNoWaveformData ?? "No waveform data",
        w / 2,
        h / 2 - 6,
      );
      ctx.textAlign = "left";
      return;
    }
    const barW = w / this.waveformPeaks.length;
    const progress = this.hasValidDuration() ? this.currentTime / this.duration : 0;
    this.waveformPeaks.forEach((peak, i) => {
      const bh = Math.max(4, Math.min(1, peak) * (h - 10));
      ctx.fillStyle = i / this.waveformPeaks.length <= progress ? "#38bdf8" : "#475569";
      ctx.fillRect(i * barW + 1, (h - bh) / 2, Math.max(1.5, barW - 2), bh);
    });
  }

  private handleSubmitNote(e: Event): void {
    e.preventDefault();
    if (!this.canAddNote()) return;
    const content = this.draftNote.trim();
    if (!content) return;
    this.dispatchEvent(
      new CustomEvent("vellum-add-timecode-note", {
        detail: { startSec: this.currentTime, content },
        bubbles: true,
        composed: true,
      }),
    );
    this.draftNote = "";
  }

  private handleNoteKeyDown(e: KeyboardEvent, startSec: number): void {
    if (e.key !== "Enter" && e.key !== " " && e.key !== "Spacebar") return;
    e.preventDefault();
    e.stopPropagation();
    this.seekTo(startSec);
  }

  private onLoadedMetadata(e: Event): void {
    const el = e.target as HTMLMediaElement;
    if (Number.isFinite(el.duration) && el.duration > 0) {
      this.duration = el.duration;
      this.mediaError = null;
    }
    const isVideo =
      this.mediaType === "video" ||
      (typeof HTMLVideoElement !== "undefined" && el instanceof HTMLVideoElement);
    if (isVideo) {
      const video = el as HTMLVideoElement;
      if (video.readyState >= 2 && computeCaptureDimensions(video.videoWidth, video.videoHeight)) {
        this.frameReady = true;
      }
    }
  }

  private onMediaError(e: Event): void {
    this.applyMediaError((e.target as HTMLMediaElement | null)?.error?.code);
  }

  private renderMediaElement(): TemplateResult {
    const bindMedia = (e: Event) => this.onLoadedMetadata(e);
    const onError = (e: Event) => this.onMediaError(e);
    const onTime = (e: Event) => {
      this.currentTime = (e.target as HTMLMediaElement).currentTime;
    };
    const onPlay = () => {
      this.playing = true;
    };
    const onPause = () => {
      this.playing = false;
    };
    if (this.mediaType === "video") {
      return html`<div class="stage">${this.src ? html`<video src=${this.src} ?hidden=${Boolean(this.mediaError)} @loadedmetadata=${bindMedia} @durationchange=${bindMedia} @loadeddata=${bindMedia} @canplay=${bindMedia} @error=${onError} @timeupdate=${onTime} @play=${onPlay} @pause=${onPause} @ended=${onPause}></video>` : html`<div style="color:#38bdf8;font-family:monospace;font-size:15px;">${getMessages(this.locale).ui.mediaTimecodeReview} · ${formatTimecode(this.currentTime)}</div>`}${this.mediaError ? html`<div class="media-error" role="alert">${this.mediaError}</div>` : ""}</div>`;
    }
    return html`${this.mediaError ? html`<div class="media-error media-error--inline" role="alert">${this.mediaError}</div>` : ""}${this.src ? html`<audio src=${this.src} @loadedmetadata=${bindMedia} @durationchange=${bindMedia} @error=${onError} @timeupdate=${onTime} @play=${onPlay} @pause=${onPause} @ended=${onPause}></audio>` : ""}`;
  }

  override render(): TemplateResult {
    const ui = getMessages(this.locale).ui;
    const labels = getMediaViewerLabels(this.locale);
    const validDur = this.hasValidDuration();
    const safeDur = validDur ? this.duration : 0;
    const pct = safeDur > 0 ? Math.max(0, Math.min(100, (this.currentTime / safeDur) * 100)) : 0;
    const durationLabel = validDur ? formatTimecode(this.duration) : labels.unknownDuration;

    return html`
      <div class="media-root" tabindex="0" @keydown=${(e: KeyboardEvent) => this.hotkeys.handleKeyDown(e)}>
        ${this.renderMediaElement()}
        <div class="waveform-wrap">
          <canvas class="wave" width="600" height="58"></canvas>
          ${this.annotations.map((ann, idx) => {
            if (safeDur <= 0) return "";
            const left = (ann.startSec / safeDur) * 100;
            const span = ((ann.endSec ?? ann.startSec + 2) - ann.startSec) / safeDur;
            const color = MARKER_COLORS[idx % MARKER_COLORS.length] ?? "#38bdf8";
            return html`<div class="marker" style="left:${left}%;width:${Math.max(1.5, span * 100)}%;background:${color};"></div>`;
          })}
          <div class="playhead" style="left:${pct}%;"></div>
        </div>
        <div class="controls">
          <button type="button" class="primary" ?disabled=${Boolean(this.src && this.mediaError)} @click=${() => this.togglePlay()}>
            ${this.playing ? ui.cinePause : ui.mediaPlay}
          </button>
          <input type="range" min="0" max=${safeDur} step="0.1" ?disabled=${Boolean(this.src && (!validDur || this.mediaError))} .value=${String(this.currentTime)} @input=${(e: Event) => this.seekTo(Number.parseFloat((e.target as HTMLInputElement).value))} />
          <span class="time">${formatTimecode(this.currentTime)} / ${durationLabel}</span>
          <button type="button" ?disabled=${!this.canCaptureFrame()} @click=${() => this.captureFrameSnapshot()}>
            ${ui.captureFrame}
          </button>
        </div>
        <div class="notes">
          ${renderMediaNoteRows({
            annotations: this.annotations,
            noteSeekHint: labels.noteSeekHint,
            onSeek: (startSec) => this.seekTo(startSec),
            onKeyDown: (e, startSec) => this.handleNoteKeyDown(e, startSec),
          })}
        </div>
        <form class="note-form" @submit=${this.handleSubmitNote}>
          <input type="text" .value=${this.draftNote} @input=${(e: Event) => {
            this.draftNote = (e.target as HTMLInputElement).value;
          }} placeholder=${ui.addTimecodeNote} />
          <button type="submit" ?disabled=${!this.canAddNote()}>+</button>
        </form>
      </div>
    `;
  }
}

if (!customElements.get("vellum-media-viewer")) {
  customElements.define("vellum-media-viewer", VellumMediaViewerElement);
}

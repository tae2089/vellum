import {
  formatTimecode,
  getMessages,
  type MediaTimecodeAnnotation,
  type VellumLocale,
} from "@vellum/core";
import { html, LitElement, type TemplateResult } from "lit";
import { HotkeyRegistry } from "../controllers/hotkey-manager.js";
import { mediaViewerStyles } from "../styles/media-viewer-styles.js";

const MARKER_COLORS = ["#38bdf8", "#f59e0b", "#4ade80", "#a78bfa", "#f472b6"] as const;

export class VellumMediaViewerElement extends LitElement {
  static properties = {
    src: { type: String },
    mediaType: { type: String },
    duration: { type: Number },
    currentTime: { type: Number },
    playing: { type: Boolean },
    annotations: { attribute: false },
    waveformPeaks: { attribute: false },
    locale: { type: String },
    draftNote: { state: true },
  };

  static styles = mediaViewerStyles;

  src = "";
  mediaType: "video" | "audio" = "video";
  duration = 60;
  currentTime = 0;
  playing = false;
  annotations: MediaTimecodeAnnotation[] = [];
  waveformPeaks: number[] = [];
  locale: VellumLocale = "en";
  private draftNote = "";
  readonly hotkeys = new HotkeyRegistry();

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

  togglePlay(): void {
    const media = this.getMediaEl();
    if (media && this.src) {
      if (media.paused) {
        this.playing = true;
        void Promise.resolve(media.play?.()).catch(() => {
          this.playing = false;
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
    const safe = Math.max(0, Math.min(Math.max(0.1, this.duration), seconds));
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

  /** Draws the current video frame (or synthetic preview banner) to a canvas and returns a PNG data URL. */
  captureFrameSnapshot(): string | null {
    if (typeof document === "undefined") return null;
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 180;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    const video = this.shadowRoot?.querySelector("video");
    if (video && video.readyState >= 2) {
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    } else {
      ctx.fillStyle = "#0f172a";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "#38bdf8";
      ctx.font = "bold 18px monospace";
      ctx.fillText(`SNAPSHOT ${formatTimecode(this.currentTime)}`, 44, 88);
      ctx.fillStyle = "#94a3b8";
      ctx.font = "12px system-ui, sans-serif";
      ctx.fillText(`${this.mediaType.toUpperCase()} Review Frame`, 88, 114);
    }
    const dataUrl = canvas.toDataURL("image/png");
    this.dispatchEvent(
      new CustomEvent("vellum-frame-captured", {
        detail: { dataUrl, timecodeSec: this.currentTime },
        bubbles: true,
        composed: true,
      }),
    );
    return dataUrl;
  }

  override disconnectedCallback(): void {
    this.stopPlayback();
    super.disconnectedCallback();
  }

  private readonly draftNotesBySrc = new Map<string, string>();

  override willUpdate(changed: Map<PropertyKey, unknown>): void {
    if (changed.has("src")) {
      const prevSrc = changed.get("src");
      if (prevSrc !== undefined) {
        if (typeof prevSrc === "string") {
          this.draftNotesBySrc.set(prevSrc, this.draftNote);
        }
        this.stopPlayback();
        // Reset clock/duration and isolate unsent note drafts per media source (#1308).
        this.currentTime = 0;
        this.duration = 0;
        this.draftNote = this.draftNotesBySrc.get(this.src) ?? "";
      }
    }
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
    this.drawWaveform();
  }

  private drawWaveform(): void {
    const canvas = this.shadowRoot?.querySelector("canvas.wave") as HTMLCanvasElement | null;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    if (this.waveformPeaks.length === 0) {
      // Never fabricate fake audio peaks when no waveform data is provided (#803).
      ctx.strokeStyle = "#475569";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, h / 2);
      ctx.lineTo(w, h / 2);
      ctx.stroke();
      ctx.fillStyle = "#64748b";
      ctx.font = "11px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("No waveform data", w / 2, h / 2 - 6);
      ctx.textAlign = "left";
      return;
    }
    const barW = w / this.waveformPeaks.length;
    const progress = this.duration > 0 ? this.currentTime / this.duration : 0;
    this.waveformPeaks.forEach((peak, i) => {
      const bh = Math.max(4, Math.min(1, peak) * (h - 10));
      const x = i * barW;
      ctx.fillStyle = i / this.waveformPeaks.length <= progress ? "#38bdf8" : "#475569";
      ctx.fillRect(x + 1, (h - bh) / 2, Math.max(1.5, barW - 2), bh);
    });
  }

  private handleSubmitNote(e: Event): void {
    e.preventDefault();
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

  private onLoadedMetadata(e: Event): void {
    const el = e.target as HTMLMediaElement;
    if (Number.isFinite(el.duration) && el.duration > 0) this.duration = el.duration;
  }

  private renderMediaElement(): TemplateResult | string {
    if (this.mediaType === "video") {
      return html`<div class="stage">
        ${
          this.src
            ? html`<video
                src=${this.src}
                @loadedmetadata=${(e: Event) => this.onLoadedMetadata(e)}
                @timeupdate=${(e: Event) => {
                  this.currentTime = (e.target as HTMLVideoElement).currentTime;
                }}
                @play=${() => {
                  this.playing = true;
                }}
                @pause=${() => {
                  this.playing = false;
                }}
                @ended=${() => {
                  this.playing = false;
                }}
              ></video>`
            : html`<div style="color:#38bdf8;font-family:monospace;font-size:15px;">
                ${getMessages(this.locale).ui.mediaTimecodeReview} ·
                ${formatTimecode(this.currentTime)}
              </div>`
        }
      </div>`;
    }
    return this.src
      ? html`<audio
          src=${this.src}
          @loadedmetadata=${(e: Event) => this.onLoadedMetadata(e)}
          @timeupdate=${(e: Event) => {
            this.currentTime = (e.target as HTMLAudioElement).currentTime;
          }}
          @play=${() => {
            this.playing = true;
          }}
          @pause=${() => {
            this.playing = false;
          }}
          @ended=${() => {
            this.playing = false;
          }}
        ></audio>`
      : "";
  }

  override render(): TemplateResult {
    const ui = getMessages(this.locale).ui;
    const safeDur = Math.max(0.1, this.duration);
    const pct = Math.max(0, Math.min(100, (this.currentTime / safeDur) * 100));
    return html`
      <div
        class="media-root"
        tabindex="0"
        @keydown=${(e: KeyboardEvent) => this.hotkeys.handleKeyDown(e)}
      >
        ${this.renderMediaElement()}
        <div class="waveform-wrap">
          <canvas class="wave" width="600" height="58"></canvas>
          ${this.annotations.map((ann, idx) => {
            const left = (ann.startSec / safeDur) * 100;
            const span = ((ann.endSec ?? ann.startSec + 2) - ann.startSec) / safeDur;
            const color = MARKER_COLORS[idx % MARKER_COLORS.length] ?? "#38bdf8";
            return html`<div
              class="marker"
              style="left:${left}%;width:${Math.max(1.5, span * 100)}%;background:${color};"
            ></div>`;
          })}
          <div class="playhead" style="left:${pct}%;"></div>
        </div>
        <div class="controls">
          <button type="button" class="primary" @click=${() => this.togglePlay()}>
            ${this.playing ? ui.cinePause : ui.mediaPlay}
          </button>
          <input
            type="range"
            min="0"
            max=${safeDur}
            step="0.1"
            .value=${String(this.currentTime)}
            @input=${(e: Event) => this.seekTo(Number.parseFloat((e.target as HTMLInputElement).value))}
          />
          <span class="time">${formatTimecode(this.currentTime)} / ${formatTimecode(safeDur)}</span>
          <button type="button" @click=${() => this.captureFrameSnapshot()}>
            ${ui.captureFrame}
          </button>
        </div>
        <div class="notes">
          ${this.annotations.map(
            (ann, idx) => html`
              <div
                class="note-row"
                style="border-left-color:${MARKER_COLORS[idx % MARKER_COLORS.length] ?? "#38bdf8"};"
                @click=${() => this.seekTo(ann.startSec)}
              >
                <b style="font-family:monospace;color:#38bdf8;">${formatTimecode(ann.startSec)}</b>
                <b> ${ann.author}</b>: ${ann.content}
                <div style="margin-top:2px;">
                  ${ann.mentions.map((m) => html`<span class="mention">@${m}</span>`)}
                </div>
              </div>
            `,
          )}
        </div>
        <form class="note-form" @submit=${this.handleSubmitNote}>
          <input
            type="text"
            .value=${this.draftNote}
            @input=${(e: Event) => {
              this.draftNote = (e.target as HTMLInputElement).value;
            }}
            placeholder=${ui.addTimecodeNote}
          />
          <button type="submit">+</button>
        </form>
      </div>
    `;
  }
}

if (!customElements.get("vellum-media-viewer")) {
  customElements.define("vellum-media-viewer", VellumMediaViewerElement);
}

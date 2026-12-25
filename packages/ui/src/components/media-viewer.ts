import {
  formatTimecode,
  getMessages,
  type MediaTimecodeAnnotation,
  type VellumLocale,
} from "@vellum/core";
import { css, html, LitElement, type TemplateResult } from "lit";
import { HotkeyRegistry } from "../controllers/hotkey-manager.js";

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

  static styles = css`
    :host {
      display: block;
      font: 12px/1.45 system-ui, -apple-system, sans-serif;
      background: #1e293b;
      color: #e2e8f0;
      border: 1px solid #334155;
      border-radius: 10px;
      padding: 12px;
      box-sizing: border-box;
    }
    .stage {
      width: 100%;
      height: 200px;
      background: #020617;
      border-radius: 8px;
      overflow: hidden;
      display: flex;
      align-items: center;
      justify-content: center;
      margin-bottom: 10px;
      position: relative;
    }
    video {
      max-width: 100%;
      max-height: 100%;
      object-fit: contain;
    }
    .waveform-wrap {
      position: relative;
      height: 58px;
      background: #0f172a;
      border: 1px solid #334155;
      border-radius: 6px;
      margin-bottom: 8px;
      overflow: hidden;
    }
    canvas.wave {
      width: 100%;
      height: 100%;
      display: block;
    }
    .marker {
      position: absolute;
      top: 0;
      bottom: 0;
      opacity: 0.32;
      pointer-events: none;
    }
    .playhead {
      position: absolute;
      top: 0;
      bottom: 0;
      width: 2px;
      background: #f8fafc;
      pointer-events: none;
    }
    .controls {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 10px;
    }
    input[type="range"] {
      flex: 1;
      accent-color: #38bdf8;
    }
    button {
      background: #0f172a;
      color: #e2e8f0;
      border: 1px solid #475569;
      border-radius: 6px;
      padding: 4px 10px;
      font-size: 12px;
      cursor: pointer;
    }
    button.primary {
      background: #0284c7;
      border-color: #38bdf8;
      color: #fff;
    }
    .time {
      font-family: monospace;
      color: #94a3b8;
      white-space: nowrap;
    }
    .notes {
      display: grid;
      gap: 6px;
      max-height: 130px;
      overflow-y: auto;
      margin-bottom: 8px;
    }
    .note-row {
      background: #0f172a;
      border-left: 3px solid #38bdf8;
      border-radius: 5px;
      padding: 6px 8px;
      font-size: 11.5px;
    }
    .mention {
      display: inline-block;
      background: #1e3a8a;
      color: #bfdbfe;
      padding: 0 5px;
      border-radius: 999px;
      font-size: 10px;
      margin-right: 4px;
    }
    .note-form {
      display: flex;
      gap: 6px;
    }
    input[type="text"] {
      flex: 1;
      background: #0f172a;
      color: #e2e8f0;
      border: 1px solid #475569;
      border-radius: 6px;
      padding: 5px 8px;
      font-size: 12px;
    }
  `;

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

  togglePlay(): void {
    this.playing = !this.playing;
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
    const peaks =
      this.waveformPeaks.length > 0
        ? this.waveformPeaks
        : Array.from({ length: 72 }, (_, i) => 0.25 + 0.65 * Math.abs(Math.sin(i * 0.37)));
    const barW = w / peaks.length;
    const progress = this.duration > 0 ? this.currentTime / this.duration : 0;
    peaks.forEach((peak, i) => {
      const bh = Math.max(4, Math.min(1, peak) * (h - 10));
      const x = i * barW;
      ctx.fillStyle = i / peaks.length <= progress ? "#38bdf8" : "#475569";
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
        ${
          this.mediaType === "video"
            ? html`<div class="stage">
                ${
                  this.src
                    ? html`<video src=${this.src}></video>`
                    : html`<div style="color:#38bdf8;font-family:monospace;font-size:15px;">
                        ${ui.mediaTimecodeReview} · ${formatTimecode(this.currentTime)}
                      </div>`
                }
              </div>`
            : ""
        }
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

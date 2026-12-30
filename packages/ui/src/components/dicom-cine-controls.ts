import { getMessages, type VellumLocale } from "@vellum-sdk/core";
import { css, html, LitElement, type TemplateResult } from "lit";
import { touchTargetStyles } from "../styles/touch-target-styles.js";

const FPS_OPTIONS = [5, 10, 15, 24, 30] as const;

export class VellumDicomCineControlsElement extends LitElement {
  static properties = {
    frameIndex: { type: Number },
    totalFrames: { type: Number },
    fps: { type: Number },
    playing: { type: Boolean },
    locale: { type: String },
  };

  static styles = [
    css`
    :host {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 8px 12px;
      background: #0f172a;
      color: #e2e8f0;
      border: 1px solid #334155;
      border-radius: 8px;
      font: 12px/1.3 system-ui, -apple-system, sans-serif;
      box-sizing: border-box;
    }
    button,
    select {
      background: #1e293b;
      color: #e2e8f0;
      border: 1px solid #475569;
      border-radius: 6px;
      padding: 4px 10px;
      font-size: 12px;
      cursor: pointer;
    }
    button.active {
      background: #0284c7;
      border-color: #38bdf8;
      color: #fff;
    }
    input[type="range"] {
      flex: 1;
      accent-color: #38bdf8;
      min-width: 100px;
    }
    .counter {
      font-family: monospace;
      color: #94a3b8;
      white-space: nowrap;
    }
  `,
    touchTargetStyles,
  ];

  frameIndex = 0;
  totalFrames = 1;
  fps = 15;
  playing = false;
  locale: VellumLocale = "en";

  private togglePlay(): void {
    this.playing = !this.playing;
    this.dispatchEvent(
      new CustomEvent("vellum-cine-toggle", {
        detail: { playing: this.playing, fps: this.fps },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private handleScrub(e: Event): void {
    const idx = Number.parseInt((e.target as HTMLInputElement).value, 10);
    this.frameIndex = Number.isFinite(idx) ? idx : 0;
    this.dispatchEvent(
      new CustomEvent("vellum-cine-frame", {
        detail: { frameIndex: this.frameIndex },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private handleFps(e: Event): void {
    const next = Number.parseInt((e.target as HTMLSelectElement).value, 10);
    this.fps = Number.isFinite(next) ? next : 15;
    this.dispatchEvent(
      new CustomEvent("vellum-cine-toggle", {
        detail: { playing: this.playing, fps: this.fps },
        bubbles: true,
        composed: true,
      }),
    );
  }

  override willUpdate(changed: Map<PropertyKey, unknown>): void {
    if (changed.has("totalFrames") || changed.has("frameIndex")) {
      const maxIdx = Math.max(0, this.totalFrames - 1);
      const clamped = Math.max(0, Math.min(maxIdx, Math.trunc(this.frameIndex) || 0));
      if (clamped !== this.frameIndex) this.frameIndex = clamped;
    }
  }

  private getFpsOptions(): number[] {
    const set = new Set<number>(FPS_OPTIONS);
    if (Number.isFinite(this.fps) && this.fps > 0) set.add(this.fps);
    return [...set].sort((a, b) => a - b);
  }

  override render(): TemplateResult {
    const ui = getMessages(this.locale).ui;
    const total = Math.max(1, this.totalFrames);
    const maxIdx = total - 1;
    const clampedIdx = Math.max(0, Math.min(maxIdx, Math.trunc(this.frameIndex) || 0));
    const fpsOptions = this.getFpsOptions();
    return html`
      <button type="button" class=${this.playing ? "active" : ""} @click=${this.togglePlay}>
        ${this.playing ? ui.cinePause : ui.cinePlay}
      </button>
      <input
        type="range"
        min="0"
        max=${maxIdx}
        .value=${String(clampedIdx)}
        @input=${this.handleScrub}
      />
      <span class="counter">${ui.cineFrameLabel} ${clampedIdx + 1} / ${total}</span>
      <label style="display:flex;align-items:center;gap:4px;">
        <span>${ui.cineFps}</span>
        <select .value=${String(this.fps)} @change=${this.handleFps}>
          ${fpsOptions.map((f) => html`<option value=${String(f)} ?selected=${f === this.fps}>${f}</option>`)}
        </select>
      </label>
    `;
  }
}

if (!customElements.get("vellum-dicom-cine-controls")) {
  customElements.define("vellum-dicom-cine-controls", VellumDicomCineControlsElement);
}

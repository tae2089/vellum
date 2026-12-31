import { getMessages, type VellumLocale } from "@vellum-sdk/core";
import { css, html, LitElement, type TemplateResult } from "lit";
import { styledSelectStyles } from "../styles/styled-select-styles.js";
import { touchTargetStyles } from "../styles/touch-target-styles.js";
import { renderStyledSelect } from "./styled-select.js";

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
      gap: 0.625rem;
      padding: 0.5rem 0.75rem;
      background: #0f172a;
      color: #e2e8f0;
      border: 1px solid #334155;
      border-radius: 0.5rem;
      font: 0.75rem/1.3 system-ui, -apple-system, sans-serif;
      box-sizing: border-box;
    }
    button {
      background: #1e293b;
      color: #e2e8f0;
      border: 1px solid #475569;
      border-radius: 0.375rem;
      padding: 0.25rem 0.625rem;
      font-size: 0.75rem;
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
      min-width: 6.25rem;
    }
    .counter {
      font-family: monospace;
      color: #94a3b8;
      white-space: nowrap;
    }
    .fps-label {
      display: inline-flex;
      align-items: center;
      gap: 0.25rem;
    }
    .cine-select-wrap {
      height: 1.75rem;
      --vellum-surface: #1e293b;
      --vellum-text: #e2e8f0;
      --vellum-border: #475569;
      --vellum-text-muted: #94a3b8;
      --vellum-accent: #38bdf8;
    }
  `,
    styledSelectStyles,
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
      <label class="fps-label">
        <span>${ui.cineFps}</span>
        ${renderStyledSelect({
          displayLabel: String(this.fps),
          value: String(this.fps),
          options: fpsOptions.map((f) => ({ value: String(f), label: String(f) })),
          ariaLabel: ui.cineFps,
          wrapClass: "cine-select-wrap",
          onChange: (e: Event) => this.handleFps(e),
        })}
      </label>
    `;
  }
}

if (!customElements.get("vellum-dicom-cine-controls")) {
  customElements.define("vellum-dicom-cine-controls", VellumDicomCineControlsElement);
}

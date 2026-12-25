import type { VellumUiMessages } from "@vellum/core";
import { css, html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { trapFocusInContainer } from "../controllers/a11y-controller.js";
import { takeSelectedFile } from "../controllers/document-io.js";

@customElement("vellum-signature-modal")
export class VellumSignatureModalElement extends LitElement {
  static styles = css`
    .signature-backdrop {
      position: fixed;
      inset: 0;
      z-index: 1000;
      display: flex;
      align-items: center;
      justify-content: center;
      background: rgba(15, 23, 42, 0.48);
    }

    .signature-dialog {
      width: 468px;
      max-width: calc(100vw - 32px);
      padding: 18px;
      border-radius: 12px;
      border: 1px solid var(--vellum-border, #d8dee9);
      background: var(--vellum-surface, #ffffff);
      color: var(--vellum-text, #1f2937);
      box-shadow: 0 20px 50px rgba(15, 23, 42, 0.25);
      display: flex;
      flex-direction: column;
      gap: 12px;
      font-family: inherit;
    }

    .signature-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 15px;
      font-weight: 600;
    }

    .signature-hint {
      margin: 0;
      font-size: 12px;
      color: var(--vellum-text-muted, #6b7280);
    }

    .signature-canvas {
      width: 100%;
      height: 160px;
      border-radius: 8px;
      border: 1px dashed var(--vellum-border, #cbd5e1);
      background: #ffffff;
      cursor: crosshair;
      touch-action: none;
    }

    .signature-actions {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }

    .btn-group {
      display: flex;
      align-items: center;
      gap: 6px;
    }

    button {
      height: 32px;
      padding: 0 12px;
      border-radius: 6px;
      border: 1px solid var(--vellum-border, #d8dee9);
      background: var(--vellum-surface, #ffffff);
      color: var(--vellum-text, #1f2937);
      font-size: 12px;
      cursor: pointer;
    }

    button.primary {
      border-color: var(--vellum-accent, #2563eb);
      background: var(--vellum-accent, #2563eb);
      color: #ffffff;
      font-weight: 600;
    }

    button:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }

    input[type="file"] {
      display: none;
    }

    .signature-error {
      margin: 0;
      font-size: 12px;
      color: #b91c1c;
    }
  `;

  @property({ type: Object }) messages!: VellumUiMessages;
  @state() private hasInk = false;
  @state() private uploadError = "";
  private drawing = false;
  private uploadedDataUrl: string | null = null;
  private previousFocus: HTMLElement | null = null;

  protected firstUpdated(): void {
    this.previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.renderRoot.querySelector<HTMLButtonElement>('[data-sig-action="close"]')?.focus();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.previousFocus?.focus?.();
  }

  private getCanvas(): HTMLCanvasElement | null {
    return this.renderRoot.querySelector<HTMLCanvasElement>(".signature-canvas");
  }

  private canvasPoint(event: PointerEvent): { x: number; y: number } {
    const canvas = this.getCanvas();
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.left) / (rect.width || 1)) * canvas.width,
      y: ((event.clientY - rect.top) / (rect.height || 1)) * canvas.height,
    };
  }

  private handlePointerDown(event: PointerEvent): void {
    const canvas = this.getCanvas();
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    canvas.setPointerCapture?.(event.pointerId);
    const pt = this.canvasPoint(event);
    ctx.strokeStyle = "#111827";
    ctx.lineWidth = 2.6;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(pt.x, pt.y);
    this.drawing = true;
    this.uploadedDataUrl = null;
    this.hasInk = true;
  }

  private handlePointerMove(event: PointerEvent): void {
    if (!this.drawing) return;
    const ctx = this.getCanvas()?.getContext("2d");
    if (!ctx) return;
    const pt = this.canvasPoint(event);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
  }

  private handlePointerUp(event: PointerEvent): void {
    if (!this.drawing) return;
    this.drawing = false;
    const canvas = this.getCanvas();
    if (canvas?.hasPointerCapture?.(event.pointerId)) {
      canvas.releasePointerCapture(event.pointerId);
    }
  }

  private handleClear(): void {
    const canvas = this.getCanvas();
    const ctx = canvas?.getContext("2d");
    if (canvas && ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    this.uploadedDataUrl = null;
    this.hasInk = false;
    this.uploadError = "";
  }

  private handleUploadFile(event: Event): void {
    const file = takeSelectedFile(event);
    if (!file) return;
    if (
      !file.type.startsWith("image/") ||
      file.type === "image/svg+xml" ||
      file.name.toLowerCase().endsWith(".svg")
    ) {
      this.uploadedDataUrl = null;
      this.hasInk = false;
      this.uploadError = "Unsupported image format. Upload a PNG, JPEG, or WebP image.";
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : null;
      if (!dataUrl) {
        this.uploadError = "Failed to read the selected image file.";
        return;
      }
      const img = new Image();
      img.onload = () => {
        const canvas = this.getCanvas();
        const ctx = canvas?.getContext("2d");
        if (!canvas || !ctx) return;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        const scale = Math.min(canvas.width / img.width, canvas.height / img.height, 1);
        const w = img.width * scale;
        const h = img.height * scale;
        ctx.drawImage(img, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
        // Normalize uploaded images to compact PNG bytes matching the 420x160 signature box (#561).
        this.uploadedDataUrl = canvas.toDataURL("image/png");
        this.hasInk = true;
        this.uploadError = "";
      };
      img.onerror = () => {
        this.uploadedDataUrl = null;
        this.hasInk = false;
        this.uploadError = "Unable to decode the selected image file.";
      };
      img.src = dataUrl;
    };
    reader.onerror = () => {
      this.uploadedDataUrl = null;
      this.hasInk = false;
      this.uploadError = "Failed to read the selected image file.";
    };
    reader.readAsDataURL(file);
  }

  private handleApply(): void {
    const dataUrl = this.uploadedDataUrl ?? this.getCanvas()?.toDataURL("image/png") ?? null;
    if (!dataUrl) return;
    this.dispatchEvent(
      new CustomEvent("signature-apply", { detail: { dataUrl }, bubbles: true, composed: true }),
    );
  }

  private handleClose(): void {
    this.dispatchEvent(new CustomEvent("signature-close", { bubbles: true, composed: true }));
  }

  render() {
    const m = this.messages;
    return html`
      <div class="signature-backdrop" @click=${(e: Event) => {
        if (e.target === e.currentTarget) this.handleClose();
      }}>
        <div
          class="signature-dialog"
          role="dialog"
          aria-modal="true"
          aria-label=${m.signature}
          aria-description=${m.a11yDialogEscapeHint}
          @keydown=${(e: KeyboardEvent) => trapFocusInContainer(this.renderRoot, e, () => this.handleClose())}
        >
          <div class="signature-header">
            <span>${m.signature}</span>
            <button data-sig-action="close" @click=${this.handleClose}>${m.close}</button>
          </div>
          <p class="signature-hint">${m.drawSignatureHint}</p>
          ${this.uploadError ? html`<p class="signature-error" role="alert">${this.uploadError}</p>` : nothing}
          <canvas
            class="signature-canvas"
            width="420"
            height="160"
            @pointerdown=${this.handlePointerDown}
            @pointermove=${this.handlePointerMove}
            @pointerup=${this.handlePointerUp}
            @pointercancel=${this.handlePointerUp}
          ></canvas>
          <div class="signature-actions">
            <div class="btn-group">
              <button data-sig-action="clear" @click=${this.handleClear}>
                ${m.clearSignature}
              </button>
              <button
                data-sig-action="upload"
                @click=${() => this.renderRoot.querySelector<HTMLInputElement>("#sig-image-picker")?.click()}
              >
                ${m.uploadSignatureImage}
              </button>
              <input
                id="sig-image-picker"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                @change=${this.handleUploadFile}
              />
            </div>
            <button
              class="primary"
              data-sig-action="apply"
              ?disabled=${!this.hasInk}
              @click=${this.handleApply}
            >
              ${m.applySignature}
            </button>
          </div>
        </div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "vellum-signature-modal": VellumSignatureModalElement;
  }
}

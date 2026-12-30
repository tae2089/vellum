import type { VellumUiMessages } from "@vellum/core";
import { css, html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { trapFocusInContainer } from "../controllers/a11y-controller.js";
import { takeSelectedFile } from "../controllers/document-io.js";
import { touchTargetStyles } from "../styles/touch-target-styles.js";
import {
  hasAllowedRasterMagic,
  hasOpaqueCanvasPixels,
  isUnsupportedSignatureImage,
  MAX_SIGNATURE_UPLOAD_BYTES,
} from "./signature-upload-validate.js";

export { MAX_SIGNATURE_UPLOAD_BYTES };

const SIGNATURE_INK_COLOR = "#111827";
const SIGNATURE_LINE_WIDTH = 2.6;

@customElement("vellum-signature-modal")
export class VellumSignatureModalElement extends LitElement {
  static styles = [
    css`
    .signature-backdrop {
      position: fixed;
      inset: 0 0 var(--vellum-keyboard-cover, 0px);
      z-index: 1000;
      display: flex;
      align-items: center;
      justify-content: center;
      background: rgba(14, 24, 20, 0.48);
    }

    .signature-dialog {
      width: 468px;
      max-width: calc(100vw - 32px);
      padding: var(--vellum-space-4, 16px);
      border-radius: calc(var(--vellum-radius-lg, 12px) + 4px);
      border: 1px solid var(--vellum-border, #d3dbd7);
      background: var(--vellum-surface, #ffffff);
      color: var(--vellum-text, #16211d);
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
      font-size: calc(var(--vellum-text-lg, 14px) * 1.3);
      font-weight: 600;
    }

    .signature-hint {
      margin: 0;
      font-size: var(--vellum-text-md, 13px);
      color: var(--vellum-text-muted, #586760);
    }

    .signature-canvas {
      width: 100%;
      height: 200px;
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
      height: var(--vellum-control-md, 36px);
      padding: 0 var(--vellum-space-3, 12px);
      border-radius: var(--vellum-radius-md, 8px);
      border: 1px solid var(--vellum-border, #d3dbd7);
      background: var(--vellum-surface, #ffffff);
      color: var(--vellum-text, #16211d);
      font-size: var(--vellum-text-md, 13px);
      cursor: pointer;
    }

    button.primary {
      border-color: var(--vellum-accent, #0e6b52);
      background: var(--vellum-accent, #0e6b52);
      color: var(--vellum-on-accent, #ffffff);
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
      font-size: var(--vellum-text-md, 13px);
      color: var(--vellum-danger, #b3372f);
    }
  `,
    touchTargetStyles,
  ];

  @property({ type: Object }) messages!: VellumUiMessages;
  @state() private hasInk = false;
  @state() private uploadError = "";
  private drawing = false;
  private uploadedDataUrl: string | null = null;
  private uploadSeq = 0;
  private previousFocus: HTMLElement | null = null;

  protected firstUpdated(): void {
    // The document only names the viewer; the button that opened this is inside it.
    const { activeElement } = this.getRootNode() as Document | ShadowRoot;
    this.previousFocus = activeElement instanceof HTMLElement ? activeElement : null;
    this.renderRoot.querySelector<HTMLButtonElement>('[data-sig-action="close"]')?.focus();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.resetDraft();
    this.previousFocus?.focus?.();
  }

  private resetDraft(): void {
    this.uploadSeq += 1;
    this.drawing = false;
    const canvas = this.getCanvas();
    const ctx = canvas?.getContext("2d");
    if (canvas && ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    const picker = this.renderRoot.querySelector<HTMLInputElement>("#sig-image-picker");
    if (picker) {
      picker.value = "";
    }
    this.uploadedDataUrl = null;
    this.hasInk = false;
    this.uploadError = "";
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
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const canvas = this.getCanvas();
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    this.uploadSeq += 1;
    canvas.setPointerCapture?.(event.pointerId);
    const pt = this.canvasPoint(event);
    ctx.fillStyle = SIGNATURE_INK_COLOR;
    ctx.strokeStyle = SIGNATURE_INK_COLOR;
    ctx.lineWidth = SIGNATURE_LINE_WIDTH;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    // Paint a visible dot on pointerdown so a single mouse click or touch tap
    // creates real opaque ink rather than enabling Apply on an empty canvas (#1365).
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, SIGNATURE_LINE_WIDTH / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(pt.x, pt.y);
    this.drawing = true;
    this.uploadedDataUrl = null;
    this.hasInk = hasOpaqueCanvasPixels(ctx, canvas.width, canvas.height);
  }

  private handlePointerMove(event: PointerEvent): void {
    if (!this.drawing) return;
    const canvas = this.getCanvas();
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const pt = this.canvasPoint(event);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(pt.x, pt.y);
    if (!this.hasInk) {
      this.hasInk = hasOpaqueCanvasPixels(ctx, canvas.width, canvas.height);
    }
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
    this.resetDraft();
  }

  private readValidatedFile(file: File, seq: number): void {
    const reader = new FileReader();
    reader.onload = () => {
      if (seq !== this.uploadSeq) return;
      const dataUrl = typeof reader.result === "string" ? reader.result : null;
      if (!dataUrl) {
        this.uploadError =
          this.messages?.sigReadFailed ?? "Failed to read the selected image file.";
        return;
      }
      this.decodeUploadedImage(dataUrl, seq);
    };
    reader.onerror = () => {
      if (seq !== this.uploadSeq) return;
      this.uploadError = this.messages?.sigReadFailed ?? "Failed to read the selected image file.";
    };
    reader.readAsDataURL(file);
  }

  private handleUploadFile(event: Event): void {
    const file = takeSelectedFile(event);
    if (!file) return;
    // Preserve any existing drawn or uploaded signature when a new upload is rejected (#1366).
    const unsupportedMsg =
      this.messages?.sigUnsupportedFormat ??
      "Unsupported image format. Upload a PNG, JPEG, or WebP image.";
    if (isUnsupportedSignatureImage(file)) {
      this.uploadError = unsupportedMsg;
      return;
    }
    if (file.size > MAX_SIGNATURE_UPLOAD_BYTES) {
      this.uploadError = this.messages?.fileTooLarge ?? "The file exceeds the size limit.";
      return;
    }
    const seq = ++this.uploadSeq;
    if (typeof file.arrayBuffer === "function") {
      const head = typeof file.slice === "function" ? file.slice(0, 12) : file;
      void head
        .arrayBuffer()
        .then((buf) => {
          if (seq !== this.uploadSeq) return;
          if (!hasAllowedRasterMagic(new Uint8Array(buf))) {
            this.uploadError = unsupportedMsg;
            return;
          }
          this.readValidatedFile(file, seq);
        })
        .catch(() => {
          if (seq === this.uploadSeq) {
            this.uploadError =
              this.messages?.sigReadFailed ?? "Failed to read the selected image file.";
          }
        });
      return;
    }
    this.readValidatedFile(file, seq);
  }

  private decodeUploadedImage(dataUrl: string, seq: number): void {
    const img = new Image();
    img.onload = () => {
      if (seq !== this.uploadSeq) return;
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
      this.hasInk = hasOpaqueCanvasPixels(ctx, canvas.width, canvas.height);
      this.uploadError = "";
    };
    img.onerror = () => {
      if (seq !== this.uploadSeq) return;
      this.uploadError =
        this.messages?.sigDecodeFailed ?? "Unable to decode the selected image file.";
    };
    img.src = dataUrl;
  }

  private handleApply(event: MouseEvent): void {
    let dataUrl = this.uploadedDataUrl;
    if (!dataUrl) {
      const canvas = this.getCanvas();
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx || !hasOpaqueCanvasPixels(ctx, canvas.width, canvas.height)) {
        this.hasInk = false;
        return;
      }
      dataUrl = canvas.toDataURL("image/png");
    }
    if (!dataUrl) return;
    this.dispatchEvent(
      new CustomEvent("signature-apply", {
        detail: { dataUrl, byKeyboard: event.detail === 0 },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private handleClose(): void {
    this.resetDraft();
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

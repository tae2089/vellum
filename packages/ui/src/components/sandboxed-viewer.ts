import {
  isSandboxFrameMessage,
  isTrustedSandboxOrigin,
  SANDBOX_PROTOCOL_VERSION,
  type SandboxHostToFrameMessage,
} from "@vellum/core";
import { css, html, LitElement } from "lit";
import { customElement, property } from "lit/decorators.js";

/**
 * Optional separate-origin iframe isolation wrapper for untrusted documents (#1044).
 * Uses `sandbox="allow-scripts allow-same-origin allow-downloads"` and typed `Transferable`
 * `postMessage` frames verified against `sandboxOrigin`.
 */
@customElement("vellum-sandboxed-viewer")
export class VellumSandboxedViewerElement extends LitElement {
  static styles = css`
    :host { display: block; width: 100%; height: 100%; }
    iframe { width: 100%; height: 100%; border: 0; display: block; }
  `;

  @property({ type: String, attribute: "sandbox-src" }) sandboxSrc = "";
  @property({ type: String, attribute: "sandbox-origin" }) sandboxOrigin = "";

  private iframeEl: HTMLIFrameElement | null = null;
  private reqCounter = 1;
  private readonly pendingSave = new Map<string, (bytes: Uint8Array) => void>();

  private readonly onMessage = (event: MessageEvent): void => {
    if (!this.sandboxOrigin || !isTrustedSandboxOrigin(event.origin, this.sandboxOrigin)) return;
    if (!isSandboxFrameMessage(event.data)) return;
    const msg = event.data;
    if (msg.type === "document-saved") {
      const resolver = this.pendingSave.get(msg.requestId);
      if (resolver) {
        this.pendingSave.delete(msg.requestId);
        resolver(new Uint8Array(msg.bytes));
      }
      return;
    }
    this.dispatchEvent(
      new CustomEvent(`sandbox-${msg.type}`, { detail: msg, bubbles: true, composed: true }),
    );
  };

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener("message", this.onMessage);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("message", this.onMessage);
    this.pendingSave.clear();
  }

  private postToFrame(msg: SandboxHostToFrameMessage, transfer: Transferable[] = []): void {
    if (!this.sandboxOrigin || !this.iframeEl?.contentWindow) return;
    this.iframeEl.contentWindow.postMessage(msg, this.sandboxOrigin, transfer);
  }

  loadDocumentBytes(
    bytes: Uint8Array,
    fileName: string,
    mimeType = "application/pdf",
    password?: string,
  ): string {
    const requestId = `req-${this.reqCounter++}`;
    const copy = bytes.slice();
    this.postToFrame(
      {
        version: SANDBOX_PROTOCOL_VERSION,
        channel: "vellum-sandbox",
        type: "load-document",
        requestId,
        fileName,
        mimeType,
        bytes: copy.buffer,
        ...(password ? { password } : {}),
      },
      [copy.buffer],
    );
    return requestId;
  }

  requestSaveDocument(scrubMetadata = true): Promise<Uint8Array> {
    const requestId = `save-${this.reqCounter++}`;
    return new Promise<Uint8Array>((resolve) => {
      this.pendingSave.set(requestId, resolve);
      this.postToFrame({
        version: SANDBOX_PROTOCOL_VERSION,
        channel: "vellum-sandbox",
        type: "save-document",
        requestId,
        scrubMetadata,
      });
    });
  }

  requestPrint(): void {
    this.postToFrame({
      version: SANDBOX_PROTOCOL_VERSION,
      channel: "vellum-sandbox",
      type: "print-request",
      requestId: `print-${this.reqCounter++}`,
    });
  }

  override render() {
    return html`<iframe
      title="Vellum Sandboxed Document Viewer"
      sandbox="allow-scripts allow-same-origin allow-downloads"
      src=${this.sandboxSrc}
    ></iframe>`;
  }

  protected override firstUpdated(): void {
    this.iframeEl = this.renderRoot.querySelector("iframe");
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "vellum-sandboxed-viewer": VellumSandboxedViewerElement;
  }
}

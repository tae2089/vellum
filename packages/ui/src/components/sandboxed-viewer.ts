import {
  DEFAULT_MAX_DOCUMENT_BYTES,
  formatErrorMessage,
  getMessages,
  isSandboxFrameMessage,
  isSandboxHostMessage,
  isTrustedSandboxOrigin,
  SANDBOX_PROTOCOL_VERSION,
  type SandboxFrameToHostMessage,
  type SandboxHostToFrameMessage,
  VellumError,
  type VellumErrorCode,
  type VellumLocale,
} from "@vellum-sdk/core";
import { css, html, LitElement, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import { createRef, type Ref, ref } from "lit/directives/ref.js";

const HEADER = { channel: "vellum-sandbox", version: SANDBOX_PROTOCOL_VERSION } as const;
const DEFAULT_TIMEOUT = 30_000;
const MAX_PENDING = 64;
let nextViewerId = 1;

interface FrameTarget {
  src: string;
  origin: string;
  frame: Ref<HTMLIFrameElement>;
}

interface SaveResult {
  resolve: (bytes: Uint8Array) => void;
  reject: (error: VellumError) => void;
}

interface Pending {
  queued?: SandboxHostToFrameMessage;
  save?: SaveResult;
  timer: ReturnType<typeof setTimeout>;
}

function frameUrl(src: string, origin: string): string | null {
  try {
    const url = new URL(src);
    const expected = new URL(origin);
    if (
      !isTrustedSandboxOrigin(url.href, origin) ||
      url.origin === window.location.origin ||
      url.username ||
      url.password ||
      expected.username ||
      expected.password ||
      expected.href !== `${expected.origin}/`
    )
      return null;
    return url.href;
  } catch {
    return null;
  }
}

/** Host for a separate-origin document viewer using the v1 sandbox protocol. */
@customElement("vellum-sandboxed-viewer")
export class VellumSandboxedViewerElement extends LitElement {
  static styles = css`
    :host { display: block; width: 100%; height: 100%; }
    iframe { width: 100%; height: 100%; border: 0; display: block; }
  `;

  @property({ type: String, attribute: "sandbox-src" }) sandboxSrc = "";
  @property({ type: String, attribute: "sandbox-origin" }) sandboxOrigin = "";
  @property({ type: Number, attribute: "save-timeout-ms" }) saveTimeoutMs = DEFAULT_TIMEOUT;
  @property({ type: String }) locale: VellumLocale = "en";

  private target: FrameTarget | null = null;
  private ready = false;
  private disconnected = false;
  private readonly viewerId = nextViewerId++;
  private reqCounter = 1;
  private readonly pending = new Map<string, Pending>();

  private nextId(kind: "req" | "save" | "print"): string {
    return `${kind}-${this.viewerId}-${this.reqCounter++}`;
  }

  private failure(code: VellumErrorCode): VellumError {
    return new VellumError(code, formatErrorMessage(code, this.locale));
  }

  private emit(msg: SandboxFrameToHostMessage): void {
    this.dispatchEvent(
      new CustomEvent(`sandbox-${msg.type}`, { detail: msg, bubbles: true, composed: true }),
    );
  }

  private report(error: VellumError, requestId?: string): void {
    this.emit({
      ...HEADER,
      type: "error",
      message: error.message,
      ...(requestId && { requestId }),
    });
  }

  private take(id: string): Pending | undefined {
    const entry = this.pending.get(id);
    if (entry) {
      clearTimeout(entry.timer);
      this.pending.delete(id);
    }
    return entry;
  }

  private resetFrame(): void {
    this.ready = false;
    this.target = null;
    for (const id of this.pending.keys()) {
      this.take(id)?.save?.reject(this.failure("SANDBOX_DISCONNECTED"));
    }
  }

  // Calls can arrive in the same task as append() or a change of attributes.
  private configure(): void {
    const src = frameUrl(this.sandboxSrc, this.sandboxOrigin);
    if (this.target?.src === src) return;
    this.resetFrame();
    // A new target must never refer to the previous iframe, even before Lit commits.
    if (src) this.target = { src, origin: new URL(src).origin, frame: createRef() };
  }

  protected override willUpdate(): void {
    this.configure();
  }

  protected override updated(): void {
    if (!this.target && this.isConnected) this.report(this.failure("SANDBOX_CONFIGURATION"));
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.disconnected = false;
    window.addEventListener("message", this.onMessage);
    this.requestUpdate();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("message", this.onMessage);
    this.disconnected = true;
    this.resetFrame();
  }

  private get frameWindow(): Window | null {
    const frame = this.target?.frame.value;
    if (
      !frame?.isConnected ||
      frame.getRootNode() !== this.renderRoot ||
      frame.src !== this.target?.src
    )
      return null;
    return frame.contentWindow;
  }

  private readonly onMessage = (event: MessageEvent): void => {
    const target = this.target;
    if (
      !target ||
      event.origin !== target.origin ||
      !event.source ||
      event.source !== this.frameWindow ||
      frameUrl(this.sandboxSrc, this.sandboxOrigin) !== target.src ||
      !isSandboxFrameMessage(event.data)
    )
      return;
    const msg = event.data;
    if (msg.type === "ready") {
      if (this.ready) return;
      this.ready = true;
      for (const [id, entry] of this.pending) {
        if (entry.queued) this.send(id, entry);
      }
    } else if (msg.type === "document-saved") {
      this.take(msg.requestId)?.save?.resolve(new Uint8Array(msg.bytes));
      return;
    } else if (msg.type === "error" && msg.requestId) {
      this.take(msg.requestId)?.save?.reject(this.failure("SANDBOX_REQUEST_FAILED"));
    }
    this.emit(msg);
  };

  private send(id: string, entry: Pending): void {
    const msg = entry.queued;
    if (!msg) return;
    entry.queued = undefined;
    try {
      const frame = this.frameWindow;
      if (!frame || !this.target) throw this.failure("SANDBOX_DISCONNECTED");
      frame.postMessage(msg, this.target.origin, msg.type === "load-document" ? [msg.bytes] : []);
      if (!entry.save) this.take(id);
    } catch {
      const error = this.failure("SANDBOX_REQUEST_FAILED");
      this.take(id)?.save?.reject(error);
      this.report(error, id);
    }
  }

  private enqueue(msg: SandboxHostToFrameMessage, save?: SaveResult): void {
    if (this.disconnected) throw this.failure("SANDBOX_DISCONNECTED");
    this.configure();
    if (!this.target) throw this.failure("SANDBOX_CONFIGURATION");
    if (!isSandboxHostMessage(msg) || this.pending.size >= MAX_PENDING) {
      throw this.failure("SANDBOX_REQUEST_FAILED");
    }
    if (msg.type === "load-document" && !this.ready) {
      let bytes = msg.bytes.byteLength;
      for (const { queued } of this.pending.values()) {
        if (queued?.type === "load-document") bytes += queued.bytes.byteLength;
      }
      if (bytes > DEFAULT_MAX_DOCUMENT_BYTES) throw this.failure("SANDBOX_REQUEST_FAILED");
    }
    const id = msg.requestId;
    const timeout = save ? this.saveTimeoutMs : DEFAULT_TIMEOUT;
    const timer = setTimeout(
      () => {
        const error = this.failure("SANDBOX_TIMEOUT");
        this.take(id)?.save?.reject(error);
        this.report(error, id);
      },
      Number.isFinite(timeout) && timeout > 0 && timeout <= 2_147_483_647
        ? timeout
        : DEFAULT_TIMEOUT,
    );
    const entry = { queued: msg, save, timer };
    this.pending.set(id, entry);
    if (this.ready) this.send(id, entry);
  }

  loadDocumentBytes(
    bytes: Uint8Array,
    fileName: string,
    mimeType = "application/pdf",
    password?: string,
  ): string {
    if (bytes.byteLength > DEFAULT_MAX_DOCUMENT_BYTES) throw this.failure("SANDBOX_REQUEST_FAILED");
    const requestId = this.nextId("req");
    this.enqueue({
      ...HEADER,
      type: "load-document",
      requestId,
      fileName,
      mimeType,
      bytes: new Uint8Array(bytes).buffer,
      ...(password ? { password } : {}),
    });
    return requestId;
  }

  requestSaveDocument(): Promise<Uint8Array>;
  requestSaveDocument(legacyFlag?: boolean): Promise<Uint8Array> {
    // Keep old JavaScript callers from treating ordinary saved bytes as scrubbed.
    if (legacyFlag === true) return Promise.reject(this.failure("PAGE_OPERATION_FAILED"));
    return new Promise<Uint8Array>((resolve, reject) => {
      this.enqueue(
        {
          ...HEADER,
          type: "save-document",
          requestId: this.nextId("save"),
        },
        { resolve, reject },
      );
    });
  }

  requestPrint(): void {
    this.enqueue({ ...HEADER, type: "print-request", requestId: this.nextId("print") });
  }

  override render(): unknown {
    if (!this.target) return nothing;
    return keyed(
      this.target,
      html`<iframe
      ${ref(this.target.frame)}
      title=${getMessages(this.locale).ui.sandboxFrameTitle ?? "Vellum Sandboxed Document Viewer"}
      sandbox="allow-scripts allow-same-origin allow-downloads allow-modals"
      allow="cross-origin-isolated"
      src=${this.target.src}
    ></iframe>`,
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "vellum-sandboxed-viewer": VellumSandboxedViewerElement;
  }
}

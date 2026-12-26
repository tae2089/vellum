import { DEFAULT_MAX_DOCUMENT_BYTES } from "./document-response.js";
import { MAX_PDF_PAGE_COUNT } from "./worker/render-limits.js";

export const SANDBOX_PROTOCOL_VERSION = 1;

export type SandboxHostToFrameMessage =
  | {
      version: typeof SANDBOX_PROTOCOL_VERSION;
      channel: "vellum-sandbox";
      type: "load-document";
      requestId: string;
      fileName: string;
      mimeType: string;
      bytes: ArrayBuffer;
      password?: string;
    }
  | {
      version: typeof SANDBOX_PROTOCOL_VERSION;
      channel: "vellum-sandbox";
      type: "save-document";
      requestId: string;
    }
  | {
      version: typeof SANDBOX_PROTOCOL_VERSION;
      channel: "vellum-sandbox";
      type: "print-request";
      requestId: string;
    };

export type SandboxFrameToHostMessage =
  | {
      version: typeof SANDBOX_PROTOCOL_VERSION;
      channel: "vellum-sandbox";
      type: "ready";
    }
  | {
      version: typeof SANDBOX_PROTOCOL_VERSION;
      channel: "vellum-sandbox";
      type: "document-loaded";
      requestId: string;
      pageCount: number;
      title: string;
    }
  | {
      version: typeof SANDBOX_PROTOCOL_VERSION;
      channel: "vellum-sandbox";
      type: "document-saved";
      requestId: string;
      bytes: ArrayBuffer;
    }
  | {
      version: typeof SANDBOX_PROTOCOL_VERSION;
      channel: "vellum-sandbox";
      type: "download-request";
      fileName: string;
      bytes: ArrayBuffer;
    }
  | {
      version: typeof SANDBOX_PROTOCOL_VERSION;
      channel: "vellum-sandbox";
      type: "error";
      requestId?: string;
      message: string;
    };

/** Verifies that an incoming `postMessage` matches the configured separate sandbox origin (#1044). */
export function isTrustedSandboxOrigin(eventOrigin: string, expectedOrigin: string): boolean {
  try {
    const a = new URL(eventOrigin);
    const b = new URL(expectedOrigin);
    return (
      (a.protocol === "https:" || a.protocol === "http:") &&
      a.protocol === b.protocol &&
      a.origin === b.origin
    );
  } catch {
    return false;
  }
}

type Fields = Record<string, (value: unknown) => boolean>;
type Payload = { required: Fields; optional?: Fields };

function text(max: number, min = 0) {
  return (value: unknown) =>
    typeof value === "string" && value.length >= min && value.length <= max;
}

const requestId = text(128, 1);
const fileName = text(1024);

function bytes(value: unknown): boolean {
  return (
    value instanceof ArrayBuffer &&
    value.byteLength > 0 &&
    value.byteLength <= DEFAULT_MAX_DOCUMENT_BYTES
  );
}

function pageCount(value: unknown): boolean {
  return (
    typeof value === "number" && Number.isInteger(value) && value > 0 && value <= MAX_PDF_PAGE_COUNT
  );
}

const hostPayloads = {
  "load-document": {
    required: { requestId, fileName, mimeType: text(256), bytes },
    optional: { password: text(1024) },
  },
  "save-document": {
    required: { requestId },
    // Receive legacy v1 booleans only so the frame can reply to old hosts.
    // A true request must fail without saving. A false request is an ordinary save.
    optional: { scrubMetadata: (value) => typeof value === "boolean" },
  },
  "print-request": { required: { requestId } },
} satisfies Record<SandboxHostToFrameMessage["type"], Payload>;

const framePayloads = {
  ready: { required: {} },
  "document-loaded": { required: { requestId, pageCount, title: text(1024) } },
  "document-saved": { required: { requestId, bytes } },
  "download-request": { required: { fileName, bytes } },
  error: { required: { message: text(1024) }, optional: { requestId } },
} satisfies Record<SandboxFrameToHostMessage["type"], Payload>;

function matchesPayload(data: Record<string, unknown>, { required, optional = {} }: Payload) {
  for (const [key, check] of Object.entries(required)) {
    if (!Object.hasOwn(data, key) || !check(data[key])) return false;
  }
  for (const key of Reflect.ownKeys(data)) {
    if (key === "version" || key === "channel" || key === "type" || Object.hasOwn(required, key))
      continue;
    if (typeof key !== "string" || !Object.hasOwn(optional, key) || !optional[key](data[key]))
      return false;
  }
  return true;
}

function matchesMessage(data: unknown, payloads: Record<string, Payload>): boolean {
  if (!data || typeof data !== "object") return false;
  const proto = Object.getPrototypeOf(data);
  if (proto !== Object.prototype && proto !== null) return false;
  const obj = data as Record<string, unknown>;
  return (
    obj.channel === "vellum-sandbox" &&
    obj.version === SANDBOX_PROTOCOL_VERSION &&
    typeof obj.type === "string" &&
    Object.hasOwn(payloads, obj.type) &&
    matchesPayload(obj, payloads[obj.type])
  );
}

/** Validate a version 1 request before handling it inside the sandbox. */
export function isSandboxHostMessage(data: unknown): data is SandboxHostToFrameMessage {
  return matchesMessage(data, hostPayloads);
}

/** Validate a version 1 response or notification before handling it in the host. */
export function isSandboxFrameMessage(data: unknown): data is SandboxFrameToHostMessage {
  return matchesMessage(data, framePayloads);
}

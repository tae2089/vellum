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
      scrubMetadata?: boolean;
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
    return a.origin !== "null" && a.origin === b.origin;
  } catch {
    return false;
  }
}

export function isSandboxFrameMessage(data: unknown): data is SandboxFrameToHostMessage {
  if (!data || typeof data !== "object") return false;
  const obj = data as Record<string, unknown>;
  return (
    obj.channel === "vellum-sandbox" &&
    obj.version === SANDBOX_PROTOCOL_VERSION &&
    typeof obj.type === "string"
  );
}

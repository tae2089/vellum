import { describe, expect, it, vi } from "vitest";
import {
  isSandboxFrameMessage,
  isSandboxHostMessage,
  isTrustedSandboxOrigin,
  SANDBOX_PROTOCOL_VERSION,
  type SandboxFrameToHostMessage,
  type SandboxHostToFrameMessage,
} from "../src/sandbox-protocol.js";

// Scale the shared document budget down so both boundaries use tiny transfers.
vi.mock("../src/document-response.js", () => ({
  // biome-ignore lint/style/useNamingConvention: mirror the exported SDK constant
  DEFAULT_MAX_DOCUMENT_BYTES: 8,
}));

const envelope = { version: SANDBOX_PROTOCOL_VERSION, channel: "vellum-sandbox" } as const;
const requestId = "request-1";
const bytes = new ArrayBuffer(8);
const fileName = "example.pdf";
const load = {
  ...envelope,
  type: "load-document",
  requestId,
  fileName,
  mimeType: "application/pdf",
  bytes,
} as const;
const save = { ...envelope, type: "save-document", requestId } as const;
const loaded = {
  ...envelope,
  type: "document-loaded",
  requestId,
  title: "Example",
  pageCount: 1,
} as const;
const saved = { ...envelope, type: "document-saved", requestId, bytes } as const;
const download = { ...envelope, type: "download-request", fileName, bytes } as const;
const error = { ...envelope, type: "error", message: "Could not save." } as const;

const host = [
  load,
  save,
  { ...envelope, type: "print-request", requestId },
] satisfies SandboxHostToFrameMessage[];
const frame = [
  { ...envelope, type: "ready" },
  loaded,
  saved,
  download,
  error,
] satisfies SandboxFrameToHostMessage[];

describe("sandbox version 1 messages (#1155, #1166)", () => {
  it.each([...host, ...frame])("requires exactly the fields of $type", (message) => {
    const fromHost = host.some((item) => item.type === message.type);
    const accepts = fromHost ? isSandboxHostMessage : isSandboxFrameMessage;
    const other = fromHost ? isSandboxFrameMessage : isSandboxHostMessage;
    expect(accepts(structuredClone(message))).toBe(true);
    expect(other(message)).toBe(false);
    expect(accepts({ ...message, extra: true })).toBe(false);
    expect(accepts({ ...message, version: 2 })).toBe(false);
    expect(accepts({ ...message, channel: "other" })).toBe(false);
    for (const key of Object.keys(message)) {
      const incomplete = { ...message };
      Reflect.deleteProperty(incomplete, key);
      expect(accepts(incomplete), key).toBe(false);
      expect(accepts({ ...message, [key]: null }), key).toBe(false);
    }
  });

  it("accepts optional fields only where defined", () => {
    expect(isSandboxHostMessage({ ...load, password: "example" })).toBe(true);
    expect(isSandboxFrameMessage({ ...error, requestId })).toBe(true);
    expect(isSandboxHostMessage({ ...save, password: "example" })).toBe(false);
    expect(isSandboxHostMessage({ ...load, scrubMetadata: true })).toBe(false);
    expect(isSandboxFrameMessage({ ...download, requestId })).toBe(false);
    expect(isSandboxFrameMessage({ ...error, requestId: undefined })).toBe(false);
  });

  it("recognizes legacy v1 save booleans so the frame can reply to obsolete requests", () => {
    expect(isSandboxHostMessage({ ...save, scrubMetadata: false })).toBe(true);
    expect(isSandboxHostMessage({ ...save, scrubMetadata: true })).toBe(true);
    expect(isSandboxHostMessage({ ...save, scrubMetadata: 1 })).toBe(false);
    expect(isSandboxHostMessage({ ...save, scrubMetadata: true, other: "" })).toBe(false);
  });

  it("checks request identifiers on requests, replies and optional error correlations", () => {
    for (const id of ["r", "r".repeat(128)]) {
      expect(isSandboxHostMessage({ ...save, requestId: id })).toBe(true);
      expect(isSandboxFrameMessage({ ...saved, requestId: id })).toBe(true);
    }
    for (const id of ["", "r".repeat(129), 1]) {
      expect(isSandboxHostMessage({ ...load, requestId: id })).toBe(false);
      expect(isSandboxFrameMessage({ ...loaded, requestId: id })).toBe(false);
      expect(isSandboxFrameMessage({ ...error, requestId: id })).toBe(false);
    }
  });

  it("checks the limits for each text field", () => {
    const text = "가".repeat(1024);
    const mimeType = "a".repeat(256);
    expect(isSandboxHostMessage({ ...load, mimeType, fileName: text, password: text })).toBe(true);
    expect(isSandboxFrameMessage({ ...loaded, title: text })).toBe(true);
    expect(isSandboxFrameMessage({ ...download, fileName: text })).toBe(true);
    expect(isSandboxFrameMessage({ ...error, message: text })).toBe(true);
    expect(isSandboxHostMessage({ ...load, mimeType: `${mimeType}a` })).toBe(false);
    const longer = `${text}가`;
    expect(isSandboxHostMessage({ ...load, fileName: longer })).toBe(false);
    expect(isSandboxHostMessage({ ...load, password: longer })).toBe(false);
    expect(isSandboxFrameMessage({ ...loaded, title: longer })).toBe(false);
    expect(isSandboxFrameMessage({ ...download, fileName: longer })).toBe(false);
    expect(isSandboxFrameMessage({ ...error, message: longer })).toBe(false);
  });

  it("accepts nonempty ArrayBuffers up to the shared document budget", () => {
    expect(isSandboxHostMessage({ ...load, bytes: new ArrayBuffer(1) })).toBe(true);
    for (const data of [new Uint8Array(1), new ArrayBuffer(0), new ArrayBuffer(9)]) {
      expect(isSandboxHostMessage({ ...load, bytes: data })).toBe(false);
      expect(isSandboxFrameMessage({ ...saved, bytes: data })).toBe(false);
      expect(isSandboxFrameMessage({ ...download, bytes: data })).toBe(false);
    }
  });

  it("requires a positive integer within the PDF page limit", () => {
    expect(isSandboxFrameMessage({ ...loaded, pageCount: 10_000 })).toBe(true);
    for (const pageCount of [0, 0.5, 10_001, "1"]) {
      expect(isSandboxFrameMessage({ ...loaded, pageCount })).toBe(false);
    }
  });

  it("ignores unrelated messages", () => {
    for (const message of [null, 1, "ready", [], { ...envelope, type: "other" }]) {
      expect(isSandboxHostMessage(message)).toBe(false);
      expect(isSandboxFrameMessage(message)).toBe(false);
    }
  });
});

describe("sandbox message origins", () => {
  it("matches an HTTP(S) origin against the configured URL", () => {
    const viewer = "https://viewer.example:443/frame";
    expect(isTrustedSandboxOrigin("https://viewer.example", viewer)).toBe(true);
    expect(isTrustedSandboxOrigin("http://localhost:3000", "http://localhost:3000/")).toBe(true);
    expect(isTrustedSandboxOrigin("http://viewer.example", viewer)).toBe(false);
    expect(isTrustedSandboxOrigin("https://viewer.example:8443", viewer)).toBe(false);
    expect(isTrustedSandboxOrigin("ftp://viewer.example", "ftp://viewer.example")).toBe(false);
    expect(isTrustedSandboxOrigin("null", viewer)).toBe(false);
  });
});

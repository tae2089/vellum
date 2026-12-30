import { enMessages, VellumError } from "@vellum-sdk/core";
import { describe, expect, it } from "vitest";
import {
  describeLoadSource,
  formatLoadErrorNotice,
  loadFailureReason,
  viewerErrorDetail,
} from "../src/controllers/load-failure.js";

describe("document load notices", () => {
  it("keeps only a decoded and sanitized filename from relative or absolute URLs", () => {
    const file = "files/a%E2%80%AE%20%20b.pdf?params=abc#section";
    for (const source of [file, new URL(file, "https://example.org/")]) {
      expect(describeLoadSource(source)).toEqual({ name: "a b.pdf", empty: false });
    }
    for (const source of [
      "https://example.org",
      "data:,hello",
      "blob:https://example.org/id",
      "x%zz",
    ]) {
      expect(describeLoadSource(source).name).toBe("document");
    }
    expect(describeLoadSource(Object.assign(new Blob(), { fileName: "  older.pdf " })).name).toBe(
      "older.pdf",
    );
  });
  it("records size before the Worker takes ownership of the buffer", () => {
    for (const source of [new ArrayBuffer(0), new Uint8Array(), new Blob()]) {
      expect(describeLoadSource(source)).toEqual({ name: "document", empty: true });
    }
    const bytes = new Uint8Array([1]);
    const label = describeLoadSource(bytes);
    structuredClone(bytes, { transfer: [bytes.buffer] });
    expect(label.empty).toBe(false);
  });
  it("tells the user an oversized image can be reopened at a lower resolution (#2579)", () => {
    const err = new VellumError("RENDER_FAILED", "internal detail", {
      details: { reason: "IMAGE_TOO_LARGE", width: 6000, height: 4000, pixels: 24_000_000 },
    });
    const failure = { ...describeLoadSource("big.jpg"), ...loadFailureReason(err) };
    expect(formatLoadErrorNotice("en", failure)).toMatch(/^big\.jpg — .*lower resolution/);
    expect(formatLoadErrorNotice("ko", failure)).toMatch(/^big\.jpg — .*해상도를 낮/);
  });
  it("keeps native failures out of localized notices and available to the host", () => {
    const err = new Error("Native failure");
    const failure = { ...describeLoadSource("bad.png"), ...loadFailureReason(err) };
    expect(formatLoadErrorNotice("en", failure)).toBe(
      `bad.png — ${enMessages.errors.DOCUMENT_OPEN_FAILED}`,
    );
    expect(viewerErrorDetail(err)).toEqual({ code: "UNKNOWN", message: err.message });
    expect(formatLoadErrorNotice("ko", null)).toBeNull();
  });
  it("#2701: names the size limit, not corruption, when a document has too much to show", () => {
    const err = new VellumError("DOCUMENT_OPEN_FAILED", "Page count exceeds limit", {
      details: { totalPages: 2001, limit: 2000 },
    });
    const failure = { ...describeLoadSource("big.xlsx"), ...loadFailureReason(err) };
    expect(formatLoadErrorNotice("en", failure)).toBe(
      `big.xlsx — ${enMessages.errors.OFFICE_FALLBACK_LIMIT}`,
    );
  });
  it("distinguishes file size limits from network failures in both locales", () => {
    const file = describeLoadSource("large.pdf");
    const err = new VellumError("FETCH_FAILED", "Size limit exceeded", {
      details: { maxDocumentBytes: 1 },
    });
    const failure = { ...file, ...loadFailureReason(err) };
    expect(formatLoadErrorNotice("ko", failure)).toContain("허용된 크기");
    expect(formatLoadErrorNotice("en", failure)).toContain("size limit");
    const network = new VellumError("FETCH_FAILED", "Network error");
    expect(formatLoadErrorNotice("en", { ...file, ...loadFailureReason(network) })).toContain(
      enMessages.errors.FETCH_FAILED,
    );
  });
});

import { describe, expect, it, vi } from "vitest";
import { decodeDicomRleFrame } from "../src/adapters/dicom-rle.js";
import { MAX_IFC_BYTES, parseIfcStepDocument } from "../src/adapters/ifc-parser.js";
import {
  DEFAULT_PRESENCE_COLOR,
  PresenceTracker,
  sanitizePresenceColor,
} from "../src/collaboration-presence.js";
import { resolveDocumentSource } from "../src/document-loader.js";
import { formatDiagnosticSummary, VellumError } from "../src/errors.js";
import { formatErrorMessage } from "../src/i18n.js";
import { tableToCsv } from "../src/pdf-data-extract.js";
import { encryptPdfBytes } from "../src/pdf-encryption.js";
import { detectPiiInPages } from "../src/pdf-pii-sanitize.js";
import { summarizePiiInPages } from "../src/pdf-pii-summary.js";

function buildMinimalPdf(): Uint8Array {
  const body = [
    "%PDF-1.4",
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj",
    "xref",
    "0 4",
    "0000000000 65535 f ",
    "0000000009 00000 n ",
    "0000000058 00000 n ",
    "0000000115 00000 n ",
    "trailer << /Size 4 /Root 1 0 R >>",
    "startxref",
    "190",
    "%%EOF",
  ].join("\n");
  return new TextEncoder().encode(body);
}

describe("PR 14 Security Hardening Batch 1 (#834, #862, #864, #865, #884, #885, #886, #897, #900)", () => {
  it("#834 formatDiagnosticSummary exposes only canonical code and localized default message", () => {
    const secretErr = new VellumError("DOCUMENT_OPEN_FAILED", "SECRET_PATH=/private/user.pdf", {
      cause: new Error("DB_PASSWORD=1234"),
      details: { userEmail: "alice@example.com" },
    });
    const ko = formatDiagnosticSummary(secretErr, "ko", formatErrorMessage);
    const en = formatDiagnosticSummary(secretErr, "en", formatErrorMessage);
    expect(ko).toEqual({
      code: "DOCUMENT_OPEN_FAILED",
      message: formatErrorMessage("DOCUMENT_OPEN_FAILED", "ko"),
      locale: "ko",
    });
    expect(en.code).toBe("DOCUMENT_OPEN_FAILED");
    const dumped = JSON.stringify(ko) + JSON.stringify(en);
    expect(dumped).not.toContain("SECRET_PATH");
    expect(dumped).not.toContain("DB_PASSWORD");
    expect(dumped).not.toContain("alice@example.com");
    expect(dumped).not.toContain("stack");

    const unknown = formatDiagnosticSummary(new Error("raw leak"), "en", formatErrorMessage);
    expect(unknown.code).toBe("UNKNOWN");
    expect(JSON.stringify(unknown)).not.toContain("raw leak");
  });

  it("#862 rejects oversized DICOM RLE headers before allocating large pixel buffers", () => {
    const tinyRle = new Uint8Array(70);
    new DataView(tinyRle.buffer).setUint32(0, 1, true);
    expect(() => decodeDicomRleFrame(tinyRle, 10000, 10000, 16, 1)).toThrow(/limit|ratio/i);
    expect(() => decodeDicomRleFrame(tinyRle, 2000, 2000, 16, 1)).toThrow(/expansion ratio/i);
  });

  it("#864 parses IFC linearly and enforces byte upper bound", () => {
    const lines = Array.from(
      { length: 2000 },
      (_, i) => `#${i + 1}=IFCWALL('w${i}',$,'Wall ${i}',$,$,$,$,$);`,
    );
    const start = performance.now();
    const doc = parseIfcStepDocument(lines.join("\n"));
    const elapsed = performance.now() - start;
    expect(doc.entities).toHaveLength(2000);
    expect(elapsed).toBeLessThan(1000);
    expect(() => parseIfcStepDocument("a".repeat(MAX_IFC_BYTES + 1))).toThrow(/exceeds limit/i);
  });

  it("#865 sanitizes external presence colors and #885 counts users without exposing details", () => {
    expect(sanitizePresenceColor("#12abEF")).toBe("#12abEF");
    expect(sanitizePresenceColor("#f0a")).toBe("#f0a");
    expect(sanitizePresenceColor("red; background-image: url(https://evil.example)")).toBe(
      DEFAULT_PRESENCE_COLOR,
    );
    expect(sanitizePresenceColor("javascript:alert(1)")).toBe(DEFAULT_PRESENCE_COLOR);

    const tracker = new PresenceTracker();
    expect(tracker.getUserCount()).toBe(0);
    tracker.joinOrUpdate({
      userId: "u1",
      name: "Kim",
      color: "red; position:fixed",
      pageIndex: 0,
      lastSeenMs: 1000,
    });
    tracker.joinOrUpdate({
      userId: "u1",
      name: "Kim",
      color: "#00ff88",
      pageIndex: 1,
      lastSeenMs: 2000,
    });
    tracker.joinOrUpdate({
      userId: "u2",
      name: "Lee",
      color: "#112233",
      pageIndex: 1,
      lastSeenMs: 2000,
    });
    expect(tracker.getUserCount()).toBe(2);
    expect(tracker.getUserCountOnPage(0)).toBe(0);
    expect(tracker.getUserCountOnPage(1)).toBe(2);
    expect(tracker.getUsers()[0]?.color).toBe("#00ff88");

    tracker.pruneStale(40_000, 30_000);
    expect(tracker.getUserCount()).toBe(0);
  });

  it("#884 summarizePiiInPages returns category counts only without raw values or labels", () => {
    const empty = summarizePiiInPages([{ pageIndex: 0, text: "clean text" }]);
    expect(empty.total).toBe(0);

    const pages = [{ pageIndex: 0, text: "Contact test@example.com or 010-1234-5678 TAG-99" }];
    const opts = { customPatterns: [{ label: "SECRET_LABEL", pattern: /TAG-\d+/g }] };
    const detailed = detectPiiInPages(pages, opts);
    const summary = summarizePiiInPages(pages, opts);
    expect(summary.total).toBe(detailed.length);
    expect(summary.counts.email).toBe(1);
    expect(summary.counts.phone).toBe(1);
    expect(summary.counts.custom).toBe(1);
    const json = JSON.stringify(summary);
    expect(json).not.toContain("test@example.com");
    expect(json).not.toContain("010-1234-5678");
    expect(json).not.toContain("SECRET_LABEL");
    expect(json).not.toContain("TAG-99");
  });

  it("#886 tableToCsv exports selected columns by index and rejects empty/invalid selections", () => {
    const table = {
      pageIndex: 0,
      headers: ["Name", "Name", "Secret"],
      rows: [["A1", "A2", "HIDDEN_VAL"], ["B1"]],
    };
    expect(tableToCsv(table, { columns: [1, 0] })).toBe("Name,Name\nA2,A1\n,B1");
    expect(tableToCsv(table)).toContain("HIDDEN_VAL");
    expect(() => tableToCsv(table, { columns: [] })).toThrow(/empty/i);
    expect(() => tableToCsv(table, { columns: [3] })).toThrow(/Invalid CSV column/i);
    expect(() => tableToCsv(table, { columns: [-1] })).toThrow(/Invalid CSV column/i);
  });

  it("#897 enforces maxDocumentBytes consistently across Uint8Array, ArrayBuffer, Blob, and mock fetch", async () => {
    const small = new Uint8Array(10);
    const big = new Uint8Array(50);
    const opts = { maxDocumentBytes: 20, enableRangeStreaming: false };

    await expect(resolveDocumentSource(small, opts)).resolves.toBeTruthy();
    await expect(resolveDocumentSource(big, opts)).rejects.toThrow(/exceeds maximum/i);
    await expect(resolveDocumentSource(big.buffer, opts)).rejects.toThrow(/exceeds maximum/i);
    await expect(resolveDocumentSource(new Blob([big]), opts)).rejects.toThrow(/exceeds maximum/i);

    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(
      async () =>
        new Response(big, {
          status: 200,
          headers: { "content-length": String(big.byteLength) },
        }),
    ) as typeof fetch;
    try {
      await expect(resolveDocumentSource("https://example.test/big.pdf", opts)).rejects.toThrow(
        /exceeds maximum/i,
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("#900 defaults encryptPdfBytes to AES-256 and warns when legacy RC4-128 is requested", () => {
    const plain = buildMinimalPdf();
    const def = encryptPdfBytes(plain, { userPassword: "pw" });
    expect(def.algorithm).toBe("aes-256");
    expect(def.warnings).toBeUndefined();

    const legacy = encryptPdfBytes(plain, { userPassword: "pw", algorithm: "rc4-128" });
    expect(legacy.algorithm).toBe("rc4-128");
    expect(legacy.warnings?.[0]).toMatch(/legacy weak|prefer AES-256/i);
  });
});

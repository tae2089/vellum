import { describe, expect, it, vi } from "vitest";
import { DicomWebClient } from "../src/adapters/dicom-compressed.js";
import { parseObjMesh } from "../src/adapters/model3d-adapter.js";
import { parseGltfJsonMesh } from "../src/adapters/model3d-gltf.js";
import { assert3dLimits, MAX_3D_BYTES } from "../src/adapters/model3d-transform.js";
import { canCreateAnnotation, canEditAnnotation } from "../src/collaboration.js";
import { resolveDocumentSource } from "../src/document-loader.js";
import { VellumEngine } from "../src/engine.js";
import { WebFontLoader } from "../src/fonts/font-loader.js";
import { runDocumentOcrWithReport } from "../src/ocr.js";
import { bytesToHex } from "../src/pdf-crypto.js";
import { sha256Bytes } from "../src/pdf-sha.js";
import { saveLinksToPdf } from "../src/pdf-structure-edit.js";
import type { DocumentAdapter } from "../src/types.js";
import { ALLOWED_LINK_SCHEMES, isSafeExternalUrl } from "../src/url-policy.js";
import { verifyAssetSha256 } from "../src/worker/pdfium-loader.js";
import {
  assertSafeRenderDimensions,
  clampRenderDimensions,
  MAX_RENDER_SIDE_PX,
} from "../src/worker/render-limits.js";

function buildMinimalPdf(): Uint8Array {
  return new TextEncoder().encode(
    [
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
    ].join("\n"),
  );
}

describe("PR 15 Security Hardening Batch 2 (#898, #899, #901, #903, #905-#910)", () => {
  it("#898 clampRenderDimensions output is always idempotent and accepted by assertSafeRenderDimensions", () => {
    const cases: Array<[number, number]> = [
      [800, 600],
      [600, 800],
      [1000, 1000],
      [20000, 10000],
      [500, 15000],
      [MAX_RENDER_SIDE_PX, MAX_RENDER_SIDE_PX],
      [0, 0],
    ];
    for (const [w, h] of cases) {
      const clamped = clampRenderDimensions(w, h);
      expect(Number.isInteger(clamped.width) && clamped.width >= 1).toBe(true);
      expect(Number.isInteger(clamped.height) && clamped.height >= 1).toBe(true);
      expect(() => assertSafeRenderDimensions(clamped.width, clamped.height)).not.toThrow();
      const again = clampRenderDimensions(clamped.width, clamped.height);
      expect(again.width).toBe(clamped.width);
      expect(again.height).toBe(clamped.height);
    }
  });

  it("#899 aborts full and range downloads cleanly without affecting independent requests", async () => {
    const origFetch = globalThis.fetch;
    const ctrl = new AbortController();
    const okCtrl = new AbortController();
    const progressCalls: number[] = [];
    let abortedFetches = 0;

    globalThis.fetch = vi.fn(async (url, init) => {
      const u = String(url);
      if (u.includes("abort-me")) {
        abortedFetches += 1;
        ctrl.abort(new Error("user cancelled"));
        if (init?.signal?.aborted) throw init.signal.reason;
        throw new Error("should be aborted");
      }
      return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
    }) as typeof fetch;

    try {
      await expect(
        resolveDocumentSource("https://example.test/abort-me.pdf", {
          signal: ctrl.signal,
          enableRangeStreaming: false,
          onProgress: (p) => progressCalls.push(p.loaded),
        }),
      ).rejects.toThrow(/cancelled/i);
      expect(progressCalls).toHaveLength(0);
      expect(abortedFetches).toBe(1);

      const okRes = await resolveDocumentSource("https://example.test/ok.pdf", {
        signal: okCtrl.signal,
        enableRangeStreaming: false,
      });
      expect(okRes.bytes.byteLength).toBe(4);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("#901 verifies SHA-256 asset integrity before execution and rejects mismatches", () => {
    const payload = new TextEncoder().encode("console.log('vellum')");
    const hex = bytesToHex(sha256Bytes(payload));
    expect(() => verifyAssetSha256(payload, hex, "pdfium.js")).not.toThrow();
    expect(() => verifyAssetSha256(payload, `sha256-${hex}`, "pdfium.js")).not.toThrow();
    expect(() => verifyAssetSha256(payload, "00".repeat(32), "pdfium.js")).toThrow(
      /Integrity mismatch/i,
    );
  });

  it("#903 enforces shared URL allowlist on both display check and saveLinksToPdf", () => {
    expect(ALLOWED_LINK_SCHEMES).toContain("https:");
    expect(isSafeExternalUrl("https://example.com")).toBe(true);
    expect(isSafeExternalUrl("mailto:test@example.com")).toBe(true);
    expect(isSafeExternalUrl("tel:+821012345678")).toBe(true);
    expect(isSafeExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeExternalUrl("file:///etc/passwd")).toBe(false);
    expect(isSafeExternalUrl("data:text/html,<script>")).toBe(false);
    expect(isSafeExternalUrl("https://example.com/\r\nInjected")).toBe(false);

    const pdf = buildMinimalPdf();
    expect(() =>
      saveLinksToPdf(pdf, [
        { pageIndex: 0, rect: [10, 10, 100, 30], uri: "javascript:alert(1)", destPageIndex: null },
      ]),
    ).toThrow(/Disallowed link URI/i);
    expect(() =>
      saveLinksToPdf(pdf, [
        { pageIndex: 0, rect: [10, 10, 100, 30], uri: "https://example.com", destPageIndex: null },
      ]),
    ).not.toThrow();
  });

  it("#905 blocks cross-origin and oversized fonts in WebFontLoader with warnings", async () => {
    const loader = new WebFontLoader({
      maxFontFileBytes: 10,
      maxTotalCacheBytes: 15,
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.endsWith("/fonts.json")) {
          return new Response(
            JSON.stringify({
              fontList: [
                { id: "evil", family: "EvilFont", file: "https://evil.example/evil.woff2" },
                { id: "big", family: "BigFont", file: "big.woff2" },
                { id: "good", family: "GoodFont", file: "good.woff2" },
              ],
            }),
            { status: 200 },
          );
        }
        if (u.endsWith("big.woff2")) return new Response(new Uint8Array(50), { status: 200 });
        return new Response(new Uint8Array(6), { status: 200 });
      },
    });
    const res = await loader.loadFontsForDocument(
      ["EvilFont", "BigFont", "GoodFont"],
      "https://fonts.example.com/assets",
    );
    expect(res.familyMap.has("EvilFont")).toBe(false);
    expect(res.familyMap.has("BigFont")).toBe(false);
    expect(res.familyMap.has("GoodFont")).toBe(true);
    expect(res.warnings?.some((w) => w.includes("Cross-origin"))).toBe(true);
    expect(res.warnings?.some((w) => w.includes("maxFontFileBytes"))).toBe(true);
  });

  it("#906 enforces HTTPS, maxResponseBytes, and no auth leakage on DicomWebClient", async () => {
    expect(() => new DicomWebClient({ baseUrl: "http://pacs.example.com" })).toThrow(/HTTPS/i);
    expect(() => new DicomWebClient({ baseUrl: "http://localhost:8042/dicom-web" })).not.toThrow();

    const client = new DicomWebClient({
      baseUrl: "https://pacs.example.com/dicom-web",
      headers: { authorization: "Bearer SECRET_TOKEN" },
      maxResponseBytes: 10,
      fetchImpl: async () => new Response(new Uint8Array(64), { status: 200 }),
    });
    try {
      await client.searchStudies();
      expect.fail("should have thrown");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      expect(msg).toContain("maxResponseBytes");
      expect(msg).not.toContain("SECRET_TOKEN");
    }
  });

  it("#907 enforces 3D byte/vertex/face bounds and populates Float32Array positions", () => {
    const mesh = parseObjMesh("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3");
    expect(mesh.positions).toBeInstanceOf(Float32Array);
    expect(mesh.positions?.length).toBe(9);
    expect(() => assert3dLimits(MAX_3D_BYTES + 1, 0, 0)).toThrow(/exceeds limit/i);

    const hugeUri = `data:application/octet-stream;base64,${"A".repeat(MAX_3D_BYTES + 4)}`;
    expect(() => parseGltfJsonMesh(`{"buffers":[{"uri":"${hugeUri}"}]}`)).toThrow(/exceeds limit/i);
  });

  it("#908 blocks remote or unclassified OCR providers under localOnly policy without calling them", async () => {
    const recognizePage = vi.fn(async () => ({ pageIndex: 0, words: [] }));
    const provider = { id: "cloud-ocr", recognizePage };
    const task = {
      existing: { pageIndex: 0, pageWidth: 100, pageHeight: 100, fullText: "native", spans: [] },
      input: { pageIndex: 0, pageWidth: 100, pageHeight: 100, imageData: new Uint8Array(4) },
    };

    const blocked = await runDocumentOcrWithReport([task], provider, {
      localOnly: true,
      providerLocality: { "cloud-ocr": "remote" },
    });
    expect(blocked.blockedReason).toMatch(/localOnly/i);
    expect(recognizePage).not.toHaveBeenCalled();

    const allowed = await runDocumentOcrWithReport([task], provider, {
      localOnly: true,
      providerLocality: { "cloud-ocr": "local" },
    });
    expect(allowed.blockedReason).toBeUndefined();
    expect(recognizePage).toHaveBeenCalledTimes(1);
  });

  it("#909 enforces independent per-engine allowedAdapters allowlist", async () => {
    const makeMock = (id: string, ext: string): DocumentAdapter => ({
      id,
      canHandle: (_m, name) => name.endsWith(ext),
      load: async (src) => ({
        title: src.fileName,
        mimeType: src.mimeType,
        pageCount: 1,
        pages: [{ pageIndex: 0, width: 100, height: 100, rotation: 0 }],
        outline: [],
      }),
      renderPage: async () => {},
      dispose: () => {},
    });

    const engineA = new VellumEngine({
      adapters: [makeMock("a", ".a"), makeMock("b", ".b")],
      allowedAdapters: ["a"],
    });
    const engineEmpty = new VellumEngine({
      adapters: [makeMock("a", ".a")],
      allowedAdapters: [],
    });

    await expect(engineA.load(new Uint8Array([1]))).rejects.toThrow();
    await expect(engineEmpty.load(new Uint8Array([1]))).rejects.toThrow();
    expect(engineA.getState().errorCode).toBe("UNSUPPORTED_FORMAT");
    expect(engineEmpty.getState().errorCode).toBe("UNSUPPORTED_FORMAT");
  });

  it("#910 verifies collaboration annotation permission matrix across roles", () => {
    const own = { author: "alice" };
    const other = { author: "bob" };

    // Read-only: cannot create or edit anything.
    expect(canCreateAnnotation({ readOnly: true })).toBe(false);
    expect(canEditAnnotation(own, { readOnly: true, currentUser: "alice" })).toBe(false);
    expect(
      canEditAnnotation(own, {
        readOnly: true,
        currentUser: "alice",
        restrictToOwnAuthor: true,
      }),
    ).toBe(false);

    // Author-only: can create and edit own, cannot edit other's or missing author.
    const authorOnly = { readOnly: false, currentUser: "alice", restrictToOwnAuthor: true };
    expect(canCreateAnnotation(authorOnly)).toBe(true);
    expect(canEditAnnotation(own, authorOnly)).toBe(true);
    expect(canEditAnnotation({ author: "ALICE" }, authorOnly)).toBe(true);
    expect(canEditAnnotation(other, authorOnly)).toBe(false);
    expect(canEditAnnotation({}, authorOnly)).toBe(false);

    // Collaborative: can create and edit any.
    const collab = { readOnly: false, currentUser: "alice", restrictToOwnAuthor: false };
    expect(canCreateAnnotation(collab)).toBe(true);
    expect(canEditAnnotation(own, collab)).toBe(true);
    expect(canEditAnnotation(other, collab)).toBe(true);
  });
});

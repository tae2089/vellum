import { describe, expect, it, vi } from "vitest";
import { createDefaultAdapters } from "../src/default-adapters.js";
import { findMatchingAdapter, prepareSourceForAdapter } from "../src/engine-state.js";
import { VellumError } from "../src/errors.js";
import { enMessages, koMessages } from "../src/i18n.js";
import { resolveRandomAccessDocumentSource } from "../src/random-access-loader.js";
import {
  createBlobRandomAccessSource,
  createBytesRandomAccessSource,
  DEFAULT_MAX_STREAMING_DOCUMENT_BYTES,
  RANDOM_ACCESS_HEADER_BYTES,
  resolveDocumentSizeBudgets,
} from "../src/random-access-source.js";

const ONE_POINT_FIVE_GB = 1_610_612_736;

function makeVirtualBlob(size: number, header: Uint8Array, type = ""): Blob {
  const sliceSpy = vi.fn((start?: number, end?: number) => {
    const s = Math.max(0, start ?? 0);
    const e = Math.min(size, end ?? size);
    const len = e - s;
    if (len > 1024 * 1024) {
      throw new Error(`Unexpected full-file read attempt: ${len} bytes`);
    }
    const out = new Uint8Array(len);
    if (s < header.byteLength) {
      const copyLen = Math.min(header.byteLength - s, len);
      out.set(header.subarray(s, s + copyLen), 0);
    }
    return new Blob([out], { type });
  });
  const blob = Object.create(Blob.prototype) as Blob;
  Object.defineProperties(blob, {
    size: { value: size, configurable: true },
    type: { value: type, configurable: true },
    slice: { value: sliceSpy, configurable: true },
    arrayBuffer: {
      value: () => {
        throw new Error("Blob.arrayBuffer() must not be called for oversized files");
      },
      configurable: true,
    },
  });
  return blob;
}

describe("RandomAccessSource (#3980)", () => {
  it("resolves paired budgets preserving explicit maxDocumentBytes restrictions", () => {
    expect(resolveDocumentSizeBudgets()).toEqual({
      inMemoryMaxBytes: 100 * 1024 * 1024,
      streamingMaxBytes: DEFAULT_MAX_STREAMING_DOCUMENT_BYTES,
    });
    expect(resolveDocumentSizeBudgets({ maxDocumentBytes: 1024 })).toEqual({
      inMemoryMaxBytes: 1024,
      streamingMaxBytes: 1024,
    });
    expect(
      resolveDocumentSizeBudgets({
        maxDocumentBytes: 10 * 1024 * 1024,
        maxStreamingDocumentBytes: 2 * 1024 * 1024 * 1024,
      }),
    ).toEqual({
      inMemoryMaxBytes: 10 * 1024 * 1024,
      streamingMaxBytes: 2 * 1024 * 1024 * 1024,
    });
  });

  it("exposes localized STREAMING_MEMORY_LIMIT_EXCEEDED error messages in ko and en", () => {
    expect(enMessages.errors.STREAMING_MEMORY_LIMIT_EXCEEDED).toBeTruthy();
    expect(koMessages.errors.STREAMING_MEMORY_LIMIT_EXCEEDED).toBeTruthy();
  });

  it("matches all default adapters from a 64 KiB header on 1.5 GB virtual Blobs without full reads", async () => {
    const adapters = createDefaultAdapters();
    const cases: Array<{ name: string; type: string; magic: number[]; expectedId: string }> = [
      {
        name: "huge.pdf",
        type: "application/pdf",
        magic: [0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37],
        expectedId: "pdf-wasm",
      },
      {
        name: "huge.pptx",
        type: "",
        magic: [0x50, 0x4b, 0x03, 0x04],
        expectedId: "pptx-office",
      },
      {
        name: "huge.docx",
        type: "",
        magic: [0x50, 0x4b, 0x03, 0x04],
        expectedId: "docx-rich",
      },
      {
        name: "huge.xlsx",
        type: "",
        magic: [0x50, 0x4b, 0x03, 0x04],
        expectedId: "xlsx-office",
      },
      {
        name: "huge.hwpx",
        type: "",
        magic: [0x50, 0x4b, 0x03, 0x04],
        expectedId: "office-wasm",
      },
      {
        name: "huge.hwp",
        type: "",
        magic: [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1],
        expectedId: "hwp-wasm",
      },
      {
        name: "huge.tif",
        type: "",
        magic: [0x49, 0x49, 0x2a, 0x00],
        expectedId: "tiff",
      },
      {
        name: "huge.png",
        type: "",
        magic: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
        expectedId: "image",
      },
      {
        name: "huge.eml",
        type: "message/rfc822",
        magic: Array.from(new TextEncoder().encode("From: a@b.com\r\n")),
        expectedId: "email",
      },
    ];

    for (const tc of cases) {
      const header = new Uint8Array(tc.magic);
      const blob = makeVirtualBlob(ONE_POINT_FIVE_GB, header, tc.type);
      Object.defineProperty(blob, "name", { value: tc.name });
      const resolved = await resolveRandomAccessDocumentSource(blob);
      expect(resolved.totalSize).toBe(ONE_POINT_FIVE_GB);
      expect(resolved.bytes.byteLength).toBe(RANDOM_ACCESS_HEADER_BYTES);
      expect(resolved.randomAccess?.kind).toBe("blob");
      const matched = findMatchingAdapter(
        adapters,
        tc.type ? resolved : { ...resolved, fileName: tc.name },
      );
      if (tc.name.endsWith(".hwpx") && typeof Worker === "undefined") {
        expect(matched.id).toBe("office-wasm");
      } else {
        expect(matched.id).toBe(tc.expectedId);
      }
    }
  });

  it("rejects explicit maxDocumentBytes violations and non-streaming adapters over inMemoryMaxBytes", async () => {
    const header = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]);
    const bigBlob = makeVirtualBlob(ONE_POINT_FIVE_GB, header, "application/pdf");
    await expect(
      resolveRandomAccessDocumentSource(bigBlob, { maxDocumentBytes: 1024 }),
    ).rejects.toMatchObject({
      code: "FETCH_FAILED",
    });

    const ra = createBlobRandomAccessSource(bigBlob, header);
    await expect(
      prepareSourceForAdapter(
        {
          id: "legacy",
          canHandle: () => true,
          load: async () => {
            throw new Error("should not run");
          },
          renderPage: async () => {},
          dispose: () => {},
        },
        {
          bytes: header,
          totalSize: ONE_POINT_FIVE_GB,
          randomAccess: ra,
          fileName: "big.bin",
          mimeType: "application/octet-stream",
        },
        1024,
      ),
    ).rejects.toBeInstanceOf(VellumError);

    const bytesRa = createBytesRandomAccessSource(new Uint8Array([1, 2, 3, 4]));
    expect(await bytesRa.readSlice(1, 2)).toEqual(new Uint8Array([2, 3]));
    expect(await bytesRa.readAll()).toEqual(new Uint8Array([1, 2, 3, 4]));
  });

  it("reads only a 64 KiB header slice for 1.5 GB HTTP 206 Range PDFs", async () => {
    const seenRanges: string[] = [];
    const header = new Uint8Array(RANDOM_ACCESS_HEADER_BYTES);
    header.set([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37], 0);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === "HEAD") {
          return new Response(null, {
            status: 200,
            headers: {
              "Accept-Ranges": "bytes",
              "Content-Length": String(ONE_POINT_FIVE_GB),
              "Content-Type": "application/pdf",
              etag: '"huge-v1"',
            },
          });
        }
        const range = new Headers(init?.headers).get("Range") ?? "";
        seenRanges.push(range);
        return new Response(header, {
          status: 206,
          headers: {
            "Content-Range": `bytes 0-${RANDOM_ACCESS_HEADER_BYTES - 1}/${ONE_POINT_FIVE_GB}`,
            "Content-Type": "application/pdf",
            etag: '"huge-v1"',
          },
        });
      }),
    );
    try {
      const resolved = await resolveRandomAccessDocumentSource("https://example.test/huge.pdf");
      expect(resolved.totalSize).toBe(ONE_POINT_FIVE_GB);
      expect(resolved.bytes.byteLength).toBe(RANDOM_ACCESS_HEADER_BYTES);
      expect(resolved.randomAccess?.kind).toBe("range");
      expect(seenRanges).toEqual([`bytes=0-${RANDOM_ACCESS_HEADER_BYTES - 1}`]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

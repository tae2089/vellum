import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildKoreanTestFont } from "../../../tests/e2e/korean-font-fixture.js";
import { documentWarnings, missingPdfFontWarning } from "../src/document-warnings.js";
import { readPdfDocumentInfo } from "../src/worker/pdfium-document.js";
import {
  installPdfFonts,
  pdfFontWarnings,
  withFontWarnings,
} from "../src/worker/pdfium-system-fonts.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";

const base = "https://fonts.example.test/sample";
const family = "한글 샘플";
const font = buildKoreanTestFont();
const text = new TextEncoder();

function serveFonts(first = font.subarray(0, 8)) {
  const manifest = {
    fontList: [
      { id: "missing", family: "Gulim", file: "incomplete.ttf" },
      { id: "sample", family, file: "sample.ttf" },
    ],
    matchPatterns: [{ match: "Report*", target: "sample" }],
    fallback: "sample",
  };
  vi.stubGlobal("fetch", async (url: string) => {
    if (url === `${base}/fonts.json`) return new Response(JSON.stringify(manifest));
    if (url === `${base}/incomplete.ttf`) return new Response(new Uint8Array(first));
    if (url === `${base}/sample.ttf`) return new Response(new Uint8Array(font));
    return new Response(null, { status: 404 });
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type Failure = "callback" | "allocation" | "registration";
type Callback = (...args: number[]) => number;

// Exercise the installed FPDF_SYSFONTINFO v1 ABI rather than calling a private mapper helper.
function moduleFixture(failure?: Failure) {
  const heap = new Uint8Array(32 * 1024);
  const words = new Int32Array(heap.buffer);
  const allocated: number[] = [];
  const freed: number[] = [];
  const added: number[] = [];
  const removed: number[] = [];
  const callbacks = new Map<number, { fn: Callback; signature: string }>();
  const installed: { mapper: number; face: string; charset: number }[] = [];
  let next = 64;
  let struct = 0;
  const setInfo = vi.fn((ptr: number) => {
    if (failure === "registration") {
      failure = undefined;
      throw new Error("Synthetic registration failure");
    }
    struct = ptr;
  });
  // biome-ignore-start lint/style/useNamingConvention: Emscripten and PDFium ABI names
  const pdfium = {
    HEAPU8: heap,
    HEAP32: words,
    _malloc(size: number) {
      if (failure === "allocation") {
        failure = undefined;
        return 0;
      }
      const ptr = next;
      next += Math.ceil(size / 8) * 8;
      allocated.push(ptr);
      return ptr;
    },
    _free(ptr: number) {
      freed.push(ptr);
    },
    addFunction(fn: Callback, signature: string) {
      if (failure === "callback" && added.length === 3) {
        failure = undefined;
        return 0;
      }
      const id = 100 + added.length;
      callbacks.set(id, { fn, signature });
      added.push(id);
      return id;
    },
    removeFunction(id: number) {
      removed.push(id);
      callbacks.delete(id);
    },
    _FPDF_SetSystemFontInfo: setInfo,
    _FPDFBookmark_GetFirstChild: () => 0,
    _FPDF_AddInstalledFont(mapper: number, ptr: number, charset: number) {
      const face = new TextDecoder().decode(heap.subarray(ptr, heap.indexOf(0, ptr)));
      installed.push({ mapper, face, charset });
    },
  } as unknown as PdfiumModule;
  // biome-ignore-end lint/style/useNamingConvention: Emscripten and PDFium ABI names

  function call(slot: number, ...args: number[]) {
    const callback = callbacks.get(words[(struct >> 2) + slot]);
    if (!struct || !callback) throw new Error("Missing system font callback");
    expect(callback.signature.length).toBe(args.length + 2); // Return type, self, arguments.
    return callback.fn(struct, ...args);
  }
  function namePtr(face: string) {
    heap.set(text.encode(`${face}\0`), 1024);
    return 1024;
  }
  function map(face: string, charset = 0) {
    return call(3, 400, 0, charset, 0, namePtr(face), 0);
  }
  function verifyReleased() {
    expect(struct).toBe(0);
    expect(callbacks.size).toBe(0);
    expect(removed.slice().sort((a, b) => a - b)).toEqual(added);
    expect(freed.slice().sort((a, b) => a - b)).toEqual(allocated);
  }
  return {
    pdfium,
    heap,
    words,
    setInfo,
    installed,
    allocated,
    freed,
    call,
    map,
    namePtr,
    verifyReleased,
  };
}

describe("PDFium system fonts (#1150)", () => {
  it("registers only usable faces, enumerates on a real mapper and releases once", async () => {
    serveFonts();
    const host = moduleFixture();
    const remove = await installPdfFonts(host.pdfium, base);
    const [struct] = host.allocated;
    expect(host.setInfo).toHaveBeenCalledExactlyOnceWith(struct);
    expect(host.words[struct >> 2]).toBe(1);
    host.call(2, 0);
    expect(host.installed).toEqual([]);
    host.call(2, 72);
    expect(host.installed).toEqual([{ mapper: 72, face: family, charset: 129 }]);
    expect(host.freed).toEqual(host.allocated.slice(1));
    remove?.();
    remove?.();
    expect(host.setInfo.mock.calls).toEqual([[struct], [0]]);
    host.verifyReleased();
  });

  it("uses the valid fallback for a rejected face and Korean requests, leaving other faces alone", async () => {
    serveFonts();
    const host = moduleFixture();
    const remove = await installPdfFonts(host.pdfium, base);
    const face = host.call(4, host.namePtr(family));
    expect(face).toBeGreaterThan(0);
    expect(host.map("Gulim")).toBe(face);
    expect(host.map("Report Heading")).toBe(face);
    expect(host.map("ABCDEF+HYSMyeongJo-Medium")).toBe(face);
    expect(host.map("Unlisted", 129)).toBe(face);
    expect(host.map("Unlisted", 130)).toBe(face);
    expect(host.map("Unlisted", 0)).toBe(0);
    expect(host.map("Helvetica")).toBe(0);
    expect(host.call(7, face)).toBe(129);
    host.call(8, face);
    expect(pdfFontWarnings(host.pdfium)).toEqual([]);
    remove?.();
    host.verifyReleased();
  });

  it("queries and copies the full font, a big-endian SFNT table and a NUL-terminated face name", async () => {
    serveFonts();
    const host = moduleFixture();
    const remove = await installPdfFonts(host.pdfium, base);
    const face = host.map(family);
    function checkCopy(expected: Uint8Array, copy: (ptr: number, size: number) => number) {
      const ptr = 4096;
      const out = host.heap.subarray(ptr, ptr + expected.length + 1);
      out.fill(0x5a);
      expect(copy(0, 0)).toBe(expected.length);
      expect(copy(ptr, expected.length - 1)).toBe(expected.length);
      expect(out.every((byte) => byte === 0x5a)).toBe(true);
      expect(copy(ptr, expected.length)).toBe(expected.length);
      expect(out.subarray(0, expected.length)).toEqual(new Uint8Array(expected));
      expect(out[expected.length]).toBe(0x5a);
    }
    checkCopy(font, (ptr, size) => host.call(5, face, 0, ptr, size));
    const record = font.indexOf("head", 12, "ascii");
    const offset = font.readUInt32BE(record + 8);
    const size = font.readUInt32BE(record + 12);
    checkCopy(font.subarray(offset, offset + size), (ptr, capacity) =>
      host.call(5, face, 0x68656164, ptr, capacity),
    );
    checkCopy(text.encode(`${family}\0`), (ptr, capacity) => host.call(6, face, ptr, capacity));
    expect(host.call(5, face, 0x6b65726e, 0, 0)).toBe(0); // No kern table in the sample.
    expect(host.call(5, 0, 0, 0, 0)).toBe(0);
    remove?.();
    host.verifyReleased();
  });

  it("keeps missing Korean face diagnostics scoped to the most recent successful open", async () => {
    const host = moduleFixture();
    const remove = await installPdfFonts(host.pdfium);
    expect(host.map("Times-Roman")).toBe(0);
    expect(pdfFontWarnings(host.pdfium)).toEqual([]);
    withFontWarnings(host.pdfium, () => {
      host.map("ABCDEF+HYSMyeongJo-Medium");
      host.map("HYSMyeongJo-Medium", 129);
      host.map("Gulim");
    });
    const previous = ["HYSMyeongJo-Medium", "Gulim"].map(missingPdfFontWarning);
    expect(pdfFontWarnings(host.pdfium)).toEqual(previous);
    expect(() =>
      withFontWarnings(host.pdfium, () => {
        host.map("Batang");
        throw new Error("Synthetic open failure");
      }),
    ).toThrow("Synthetic open failure");
    expect(pdfFontWarnings(host.pdfium)).toEqual(previous);
    expect(withFontWarnings(host.pdfium, () => host.map("Next", 130))).toBe(0);
    expect(pdfFontWarnings(host.pdfium)).toEqual([missingPdfFontWarning("Next")]);
    remove?.();
    expect(pdfFontWarnings(host.pdfium)).toEqual([]);
    const next = await installPdfFonts(host.pdfium);
    host.map("맑은 고딕");
    remove?.();
    expect(pdfFontWarnings(host.pdfium)).toEqual([missingPdfFontWarning("맑은 고딕")]);
    next?.();
    host.verifyReleased();
  });

  it("can open without custom faces when the optional font server times out", async () => {
    vi.useFakeTimers();
    const aborted = vi.fn();
    vi.stubGlobal(
      "fetch",
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () => {
            aborted();
            reject(new Error("Synthetic timeout"));
          });
        }),
    );
    const host = moduleFixture();
    const installing = installPdfFonts(host.pdfium, base);
    await vi.advanceTimersByTimeAsync(10_000);
    const remove = await installing;
    expect(aborted).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    expect(host.map("Gulim")).toBe(0);
    expect(pdfFontWarnings(host.pdfium)).toEqual([missingPdfFontWarning("Gulim")]);
    remove?.();
    host.verifyReleased();
  });

  it("does not preload fonts on PDFium builds without system font registration", async () => {
    const host = moduleFixture();
    const fetchFont = vi.fn();
    vi.stubGlobal("fetch", fetchFont);
    delete host.pdfium._FPDF_SetSystemFontInfo;
    await expect(installPdfFonts(host.pdfium, base)).resolves.toBeUndefined();
    expect(fetchFont).not.toHaveBeenCalled();
    expect(withFontWarnings(host.pdfium, () => 7)).toBe(7);
    host.verifyReleased();
  });

  it.each(["callback", "allocation", "registration"] as const)(
    "unwinds a failed %s and permits a fresh installation",
    async (stage) => {
      const host = moduleFixture(stage);
      await expect(installPdfFonts(host.pdfium)).rejects.toThrow();
      host.verifyReleased();
      const remove = await installPdfFonts(host.pdfium);
      expect(host.map("Gulim")).toBe(0);
      expect(pdfFontWarnings(host.pdfium)).toEqual([missingPdfFontWarning("Gulim")]);
      remove?.();
      host.verifyReleased();
    },
  );
});

describe("PDFium font integrity (#1146)", () => {
  const digest = createHash("sha256").update(font).digest("hex");

  it("uses only verified faces and records a substitution only in the document that requested it", async () => {
    serveFonts(font);
    const host = moduleFixture();
    const remove = await installPdfFonts(host.pdfium, base, {
      missing: "0".repeat(64),
      sample: digest,
    });
    host.call(2, 72);
    expect(host.installed).toEqual([{ mapper: 72, face: family, charset: 129 }]);
    const open = (request: string) =>
      withFontWarnings(host.pdfium, () => {
        expect(host.map(request)).toBe(1);
        return readPdfDocumentInfo(host.pdfium, 1, [], "example.pdf").warnings;
      });
    expect(open(family)).toEqual([documentWarnings.fontIntegrity]);
    expect(open("Gulim")).toEqual([documentWarnings.fontIntegrityFallback]);
    expect(() =>
      withFontWarnings(host.pdfium, () => {
        host.map(family);
        throw new Error("Synthetic replacement failure");
      }),
    ).toThrow("Synthetic replacement failure");
    expect(pdfFontWarnings(host.pdfium)).toEqual([documentWarnings.fontIntegrityFallback]);
    expect(open(family)).toEqual([documentWarnings.fontIntegrity]);
    remove?.();
    expect(pdfFontWarnings(host.pdfium)).toEqual([]);
    host.verifyReleased();
  });

  it("keeps missing face diagnostics when an empty allowlist excludes all faces", async () => {
    serveFonts(font);
    const host = moduleFixture();
    const remove = await installPdfFonts(host.pdfium, base, {});
    host.call(2, 72);
    expect(host.installed).toEqual([]);
    expect(host.map("Gulim")).toBe(0);
    expect(pdfFontWarnings(host.pdfium)).toEqual([
      missingPdfFontWarning("Gulim"),
      documentWarnings.fontIntegrity,
    ]);
    remove?.();
    host.verifyReleased();
  });

  it("keeps a verified primary and an explicitly configured fallback without warnings", async () => {
    serveFonts(font);
    const host = moduleFixture();
    const remove = await installPdfFonts(host.pdfium, base, { missing: digest, sample: digest });
    expect(host.map("Gulim")).toBe(1);
    expect(host.map("Unlisted", 129)).toBe(2);
    expect(pdfFontWarnings(host.pdfium)).toEqual([]);
    remove?.();
    host.verifyReleased();
  });

  it("reports an unavailable manifest with a fixed warning only for a configured policy", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
    const host = moduleFixture();
    const remove = await installPdfFonts(host.pdfium, base, { sample: digest });
    expect(pdfFontWarnings(host.pdfium)).toEqual([documentWarnings.fontIntegrity]);
    remove?.();
    const next = await installPdfFonts(host.pdfium, base);
    expect(pdfFontWarnings(host.pdfium)).toEqual([]);
    next?.();
    host.verifyReleased();
  });

  it("distinguishes an invalid manifest location from an omitted location without fetching either", async () => {
    const fetchFont = vi.fn();
    vi.stubGlobal("fetch", fetchFont);
    const host = moduleFixture();
    const invalid = await installPdfFonts(host.pdfium, "", {});
    expect(pdfFontWarnings(host.pdfium)).toEqual([documentWarnings.fontIntegrity]);
    invalid?.();
    const absent = await installPdfFonts(host.pdfium, undefined, {});
    expect(pdfFontWarnings(host.pdfium)).toEqual([]);
    absent?.();
    expect(fetchFont).not.toHaveBeenCalled();
    host.verifyReleased();
  });
});

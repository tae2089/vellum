import { describe, expect, it } from "vitest";
import { verifyBoxPixelsBlack } from "../src/worker/pdfium-redaction-image.js";
import { isBoxBorderPixel } from "../src/worker/pdfium-redaction-jpeg.js";
import { executeWorkerRedactionsAtomic } from "../src/worker/worker-redaction-exec.js";
import {
  buildScanPdf,
  containsBytes,
  encodeJpegWithWasm,
  inspectImages,
  makeMockRuntime,
  makeRedactionCtx,
  toNormRect,
} from "./jpeg-redaction-harness.js";
import { HAS_WASM, loadWasm } from "./xlsx-cell/pdf-annot-helpers.js";

/**
 * Generates a synthetic scanned page with vivid red/cyan blocks overlapping the exact
 * coordinates reported in #3990 (100,200,200,40 and 101.3,203.7,90,18) plus scan noise.
 */
function makeHighContrastScanBgra(w: number, h: number, seed = 7): Uint8Array {
  const out = new Uint8Array(w * h * 4);
  let s = seed >>> 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      const noise = ((s >>> 24) & 31) - 16;
      const ptX = (x / w) * 612;
      const ptY = ((h - y) / h) * 792;
      let r = 228;
      let g = 226;
      let b = 220;
      if (ptX >= 80 && ptX <= 330 && ptY >= 170 && ptY <= 270) {
        r = 245;
        g = 8;
        b = 8;
      } else if (ptX >= 360 && ptX <= 540 && ptY >= 400 && ptY <= 520) {
        r = 10;
        g = 235;
        b = 245;
      } else if (ptY >= 580 && ptY <= 680) {
        r = Math.floor(((x * 3) % 255) * 0.9);
        g = Math.floor(((y * 5) % 255) * 0.9);
        b = Math.floor((((x + y) * 2) % 255) * 0.9);
      }
      const off = (y * w + x) * 4;
      out[off] = Math.max(0, Math.min(255, b + noise));
      out[off + 1] = Math.max(0, Math.min(255, g + noise));
      out[off + 2] = Math.max(0, Math.min(255, r + noise));
      out[off + 3] = 255;
    }
  }
  return out;
}

describe("border-aware JPEG scan redaction verification (#3990)", () => {
  it("fails closed on interior leaks while allowing 1-3px border ringing only", () => {
    const w = 40;
    const h = 40;
    const stride = w * 4;
    const heap = new Uint8Array(stride * h);
    const mat = { a: 40, b: 0, c: 0, d: 40, e: 0, f: 0 };
    const inv = (x: number, y: number) => ({ u: x / 40, v: y / 40 });
    const box = { left: 10, bottom: 10, right: 30, top: 30 };

    // Border pixel at 72 (1px inside top edge) passes border tolerance with low overall mean.
    const borderPx = (10 * w + 20) * 4;
    heap[borderPx] = 72;
    expect(verifyBoxPixelsBlack(heap, 0, w, h, stride, 4, mat, inv, box, 32, 6, 112, 3)).toBe(true);

    // Interior pixel at 40 (> 32) fails closed even with border tolerance enabled.
    const interiorPx = (20 * w + 20) * 4;
    heap[borderPx] = 0;
    heap[interiorPx] = 40;
    expect(verifyBoxPixelsBlack(heap, 0, w, h, stride, 4, mat, inv, box, 32, 6, 112, 3)).toBe(
      false,
    );

    // Interior mean > 4 fails closed even when every interior pixel <= 32.
    heap[interiorPx] = 0;
    for (let y = 14; y < 26; y++) {
      for (let x = 14; x < 26; x++) {
        const off = (y * w + x) * 4;
        heap[off] = 6;
        heap[off + 1] = 6;
        heap[off + 2] = 6;
      }
    }
    expect(verifyBoxPixelsBlack(heap, 0, w, h, stride, 4, mat, inv, box, 32, 6, 112, 3)).toBe(
      false,
    );
  });

  it("scales border thickness for 4px/5px slivers and checks 8-neighbor diagonals (#4037)", () => {
    const w = 40;
    const h = 40;
    const stride = w * 4;
    const mat = { a: 40, b: 0, c: 0, d: 40, e: 0, f: 0 };
    const inv = (x: number, y: number) => ({ u: x / 40, v: y / 40 });

    // 4px and 5px tall slivers: center pixel at 56 (> 32) is rejected; outer 1px at 72 passes.
    for (const box of [
      { left: 5, bottom: 10, right: 35, top: 14 }, // height 4px -> by = 1
      { left: 5, bottom: 10, right: 35, top: 15 }, // height 5px -> by = 2
    ]) {
      const topRow = h - box.top;
      const midRow = h - Math.floor((box.top + box.bottom) / 2) - 1;
      const outer = new Uint8Array(stride * h);
      outer[(topRow * w + 20) * 4] = 72;
      expect(verifyBoxPixelsBlack(outer, 0, w, h, stride, 4, mat, inv, box, 32, 6, 112, 3)).toBe(
        true,
      );
      const center = new Uint8Array(stride * h);
      center[(midRow * w + 20) * 4] = 56;
      expect(verifyBoxPixelsBlack(center, 0, w, h, stride, 4, mat, inv, box, 32, 6, 112, 3)).toBe(
        false,
      );
    }

    // 2px tall sliver: effectiveBorderTol tightens to min(borderChTol, 64).
    const thin = { left: 5, bottom: 10, right: 35, top: 12 };
    const thinHeap = new Uint8Array(stride * h);
    thinHeap[((h - 12) * w + 20) * 4] = 72;
    expect(verifyBoxPixelsBlack(thinHeap, 0, w, h, stride, 4, mat, inv, thin, 32, 6, 112, 3)).toBe(
      false,
    );

    // 8-neighbor diagonal corner check on a 45-degree rotated coordinate frame.
    const box = { left: -2, bottom: -2, right: 2, top: 2 };
    const stepX = { x: 1.5, y: 1.5 };
    const stepY = { x: -1.5, y: 1.5 };
    // Cardinal neighbors: (+1.5, +1.5), (-1.5, -1.5), (-1.5, +1.5), (+1.5, -1.5) are ALL inside [-2,2]^2.
    // Diagonal neighbor stepX + stepY = (0, 3.0) is OUTSIDE [-2,2]^2.
    expect(isBoxBorderPixel(20, 20, w, h, 3, { x: 0, y: 0 }, stepX, stepY, box, 3)).toBe(true);
    // Slightly larger box keeps all 8 neighbors inside.
    const bigBox = { left: -4, bottom: -4, right: 4, top: 4 };
    expect(isBoxBorderPixel(20, 20, w, h, 3, { x: 0, y: 0 }, stepX, stepY, bigBox, 3)).toBe(false);
  });

  it.skipIf(!HAS_WASM)(
    "keeps /DCTDecode and <= 1.5x size over vivid red/cyan regions on 144dpi and 288dpi scans",
    async () => {
      const { pdfium, core } = await loadWasm();
      const cases = [
        { label: "144dpi-1p", w: 612 * 2, h: 792 * 2, pages: 1 },
        { label: "288dpi-1p", w: 612 * 4, h: 792 * 4, pages: 1 },
      ];
      for (const tc of cases) {
        const bgra = makeHighContrastScanBgra(tc.w, tc.h, 11);
        const origJpeg = encodeJpegWithWasm(core, bgra, tc.w, tc.h, 80);
        const pdf = buildScanPdf(Array(tc.pages).fill(origJpeg), tc.w, tc.h);
        const boxes = [
          toNormRect(100, 200, 200, 40),
          toNormRect(101.3, 203.7, 90, 18),
          toNormRect(380, 420, 120, 50),
        ];
        for (const rect of boxes) {
          const mock = makeMockRuntime(pdfium, core, pdf, tc.pages);
          try {
            executeWorkerRedactionsAtomic(makeRedactionCtx(mock.runtime), [{ pageIndex: 0, rect }]);
            const saved = mock.save();
            const imgs = inspectImages(saved);
            expect(imgs.length, `${tc.label} image count`).toBe(tc.pages);
            for (const img of imgs) {
              expect(img.dict, `${tc.label} filter`).toContain("/DCTDecode");
              expect(img.dict, `${tc.label} no Flate`).not.toContain("/FlateDecode");
              expect(img.w).toBe(tc.w);
              expect(img.h).toBe(tc.h);
            }
            expect(containsBytes(saved, origJpeg.subarray(32, 96)), `${tc.label} orig purged`).toBe(
              false,
            );
            expect(saved.byteLength / pdf.byteLength, `${tc.label} size ratio`).toBeLessThanOrEqual(
              1.5,
            );
          } finally {
            mock.dispose();
          }
        }
      }
    },
  );

  it.skipIf(!HAS_WASM)(
    "stays /DCTDecode <= 1.5x across 5-page 288dpi scan and sequential redactions",
    async () => {
      const { pdfium, core } = await loadWasm();
      const w = 612 * 4;
      const h = 792 * 4;
      const jpegs = Array.from({ length: 5 }, (_, i) =>
        encodeJpegWithWasm(core, makeHighContrastScanBgra(w, h, 31 + i), w, h, 80),
      );
      const pdf = buildScanPdf(jpegs, w, h);
      const mock = makeMockRuntime(pdfium, core, pdf, 5);
      try {
        executeWorkerRedactionsAtomic(makeRedactionCtx(mock.runtime), [
          { pageIndex: 0, rect: toNormRect(100, 200, 200, 40) },
        ]);
        executeWorkerRedactionsAtomic(makeRedactionCtx(mock.runtime), [
          { pageIndex: 0, rect: toNormRect(101.3, 203.7, 90, 18) },
        ]);
        const saved = mock.save();
        const imgs = inspectImages(saved);
        expect(imgs.length).toBe(5);
        for (const img of imgs) {
          expect(img.dict).toContain("/DCTDecode");
          expect(img.w).toBe(w);
          expect(img.h).toBe(h);
        }
        expect(saved.byteLength / pdf.byteLength).toBeLessThanOrEqual(1.5);
      } finally {
        mock.dispose();
      }
    },
  );
});

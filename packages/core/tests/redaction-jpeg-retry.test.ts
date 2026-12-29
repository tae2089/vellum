import { describe, expect, it } from "vitest";
import type { VellumCoreModule } from "../src/worker/pdfium-types.js";
import { executeWorkerRedactionsAtomic } from "../src/worker/worker-redaction-exec.js";
import {
  buildScanPdf,
  encodeJpegWithWasm,
  inspectImages,
  makeMockRuntime,
  makeRedactionCtx,
  renderPageRgba,
} from "./jpeg-redaction-harness.js";
import {
  addNoise,
  blur,
  type PtBox,
  type ScanImage,
  stampScan,
  variedBoxes,
  vividScan,
} from "./jpeg-scan-fixtures.js";
import { HAS_WASM, loadWasm } from "./xlsx-cell/pdf-annot-helpers.js";

/** Boxes per scan; large scans get fewer. `JPEG_RETRY_BOXES=100` repeats the full measurement from #4008. */
const boxCount = (im: ScanImage) => Number(process.env.JPEG_RETRY_BOXES ?? (im.w > 1300 ? 6 : 20));

/** Boxes from #4008 that used to fall back to a 6x larger lossless image. */
const REPORTED: PtBox[] = [
  { x: 57.9, y: 143.6, w: 157.6, h: 26.5 },
  { x: 63.2, y: 73.5, w: 141.8, h: 47.3 },
  { x: 92.5, y: 381.8, w: 52.1, h: 45.2 },
];

function scanPdf(core: VellumCoreModule, im: ScanImage, quality = 80, detail = 0): Uint8Array {
  const jpeg = encodeJpegWithWasm(core, im.bgra, im.w, im.h, quality, detail);
  return buildScanPdf([jpeg], im.w, im.h, im.pageW, im.pageH);
}

const toRect = (im: ScanImage, b: PtBox) => ({
  x: b.x / im.pageW,
  y: b.y / im.pageH,
  width: b.w / im.pageW,
  height: b.h / im.pageH,
});

async function openScan(
  im: ScanImage,
  pdf: (core: VellumCoreModule) => Uint8Array,
  wrapCore = (c: VellumCoreModule) => c,
) {
  const { pdfium, core } = await loadWasm();
  if (!core) throw new Error("core missing");
  const bytes = pdf(core);
  return {
    pdfium,
    bytes,
    open: () => makeMockRuntime(pdfium, wrapCore(core), bytes, 1, im.pageW, im.pageH),
  };
}

function redact(mock: ReturnType<typeof makeMockRuntime>, im: ScanImage, box: PtBox): Uint8Array {
  executeWorkerRedactionsAtomic(makeRedactionCtx(mock.runtime), [
    { pageIndex: 0, rect: toRect(im, box) },
  ]);
  return mock.save();
}

describe.skipIf(!HAS_WASM)("JPEG scan redaction retries (#4008)", () => {
  const scans: [string, () => ScanImage, number?, number?][] = [
    ["vivid 150dpi", () => vividScan(150)],
    ["vivid + noise 100dpi", () => addNoise(vividScan(100), 20)],
    ["vivid + noise 150dpi", () => addNoise(vividScan(150), 20)],
    ["vivid + noise 200dpi", () => addNoise(vividScan(200), 20)],
    ["vivid + noise 300dpi", () => addNoise(vividScan(300), 20)],
    ["blurred photo 150dpi", () => blur(vividScan(150), 4)],
    ["red stamp 150dpi", () => stampScan(150)],
    ["quality 95 4:4:4 source 150dpi", () => vividScan(150), 95, 1],
  ];

  it.each(scans)(
    "keeps every redacted %s scan a JPEG within 1.5x of the original",
    async (_name, makeScan, quality, detail) => {
      const im = makeScan();
      const { bytes, open } = await openScan(im, (core) => scanPdf(core, im, quality, detail));
      const failures: string[] = [];
      for (const box of [...REPORTED, ...variedBoxes(boxCount(im))]) {
        const mock = open();
        try {
          const saved = redact(mock, im, box);
          const ratio = saved.byteLength / bytes.byteLength;
          const isJpeg = inspectImages(saved)[0]?.dict.includes("/DCTDecode");
          if (ratio > 1.5 || !isJpeg) failures.push(`${JSON.stringify(box)} ${ratio.toFixed(2)}x`);
        } finally {
          mock.dispose();
        }
      }
      expect(failures).toEqual([]);
    },
    240_000,
  );

  it.each([
    ["an ordinary box", { x: 80, y: 130, w: 120, h: 30 }],
    ["a 3pt high sliver", { x: 80, y: 130, w: 120, h: 3 }],
    ["a 3pt wide sliver", { x: 80, y: 130, w: 3, h: 60 }],
  ])(
    "refuses every JPEG attempt that still shows original pixels inside %s",
    async (_name, box) => {
      const im = vividScan(150);
      let attempts = 0;
      // An encoder that puts a white dot back into the middle of the blackened box.
      // biome-ignore-start lint/style/useNamingConvention: Emscripten C/WASM exports
      const leaky = (core: VellumCoreModule): VellumCoreModule => ({
        ...core,
        get HEAPU8() {
          return core.HEAPU8;
        },
        _vellum_rs_encode_jpeg: (ptr, len, w, h, stride, bpp, ...rest) => {
          attempts++;
          const cx = Math.round(((box.x + box.w / 2) / im.pageW) * w);
          const cy = Math.round(((box.y + box.h / 2) / im.pageH) * h);
          for (let y = cy - 1; y <= cy + 1; y++) {
            core.HEAPU8.fill(
              255,
              ptr + y * stride + (cx - 1) * bpp,
              ptr + y * stride + (cx + 2) * bpp,
            );
          }
          return core._vellum_rs_encode_jpeg?.(ptr, len, w, h, stride, bpp, ...rest) ?? 0;
        },
      });
      // biome-ignore-end lint/style/useNamingConvention: Emscripten C/WASM exports
      const { pdfium, open } = await openScan(im, (core) => scanPdf(core, im), leaky);
      const mock = open();
      try {
        const saved = redact(mock, im, box);
        expect(attempts).toBeGreaterThan(1);
        expect(inspectImages(saved)[0]?.dict).not.toContain("/DCTDecode");
        const page = renderPageRgba(pdfium, mock.runtime.requireDoc().docHandle, 0, im.w, im.h);
        const px = Math.round(((box.x + box.w / 2) / im.pageW) * im.w);
        const py = Math.round(((box.y + box.h / 2) / im.pageH) * im.h);
        expect(
          Math.max(...page.subarray((py * im.w + px) * 4, (py * im.w + px) * 4 + 3)),
        ).toBeLessThanOrEqual(8);
      } finally {
        mock.dispose();
      }
    },
  );

  it("holds size and quality when one page is redacted repeatedly", async () => {
    const im = addNoise(vividScan(150), 20);
    const { pdfium, bytes, open } = await openScan(im, (core) => scanPdf(core, im));
    const mock = open();
    try {
      const render = () =>
        renderPageRgba(pdfium, mock.runtime.requireDoc().docHandle, 0, im.w, im.h);
      const before = render();
      let saved = bytes;
      const boxes = [...REPORTED, ...variedBoxes(5, 9)];
      for (const box of boxes) saved = redact(mock, im, box);
      expect(inspectImages(saved)[0]?.dict).toContain("/DCTDecode");
      expect(saved.byteLength / bytes.byteLength).toBeLessThanOrEqual(1.5);

      const after = render();
      const margin = 8;
      const nearBox = (x: number, y: number) =>
        boxes.some(
          (b) =>
            x > b.x - margin &&
            x < b.x + b.w + margin &&
            y > b.y - margin &&
            y < b.y + b.h + margin,
        );
      let squared = 0;
      let count = 0;
      for (let y = 0; y < im.h; y++) {
        for (let x = 0; x < im.w; x++) {
          if (nearBox((x / im.w) * im.pageW, (y / im.h) * im.pageH)) continue;
          for (let c = 0; c < 3; c++) {
            const d = before[(y * im.w + x) * 4 + c] - after[(y * im.w + x) * 4 + c];
            squared += d * d;
            count++;
          }
        }
      }
      const psnr = 10 * Math.log10((255 * 255 * count) / squared);
      expect(psnr).toBeGreaterThanOrEqual(27);
      console.info(
        `repeat PSNR ${psnr.toFixed(1)} dB, ${(saved.byteLength / bytes.byteLength).toFixed(2)}x`,
      );
    } finally {
      mock.dispose();
    }
  });
});

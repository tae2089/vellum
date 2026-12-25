import { deflateSync, inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { zlibDeflateSync } from "../src/pdf-flate.js";
import { bilinearDownsample } from "../src/pdf-image-optimize.js";
import { optimizePdfBytes, optimizePdfBytesAsync } from "../src/pdf-optimizer.js";
import { decodeRawLatin1 } from "../src/pdf-raw-latin1.js";

function buildPdfWithImage(opts: {
  width: number;
  height: number;
  flate?: boolean;
  placedPt?: number;
  hasSmask?: boolean;
}): Uint8Array {
  const raw = new Uint8Array(opts.width * opts.height * 3);
  for (let y = 0; y < opts.height; y++) {
    for (let x = 0; x < opts.width; x++) {
      const i = (y * opts.width + x) * 3;
      raw[i] = Math.round((x / opts.width) * 255);
      raw[i + 1] = Math.round((y / opts.height) * 255);
      raw[i + 2] = 160;
    }
  }
  const payload = opts.flate ? new Uint8Array(deflateSync(raw)) : raw;
  const placed = opts.placedPt ?? 144;
  const content = `q ${placed} 0 0 ${placed} 72 500 cm /Im0 Do Q`;
  const parts: Uint8Array[] = [];
  const offsets: number[] = [0];
  let cursor = 0;
  const enc = (s: string) => new TextEncoder().encode(s);
  const push = (b: Uint8Array) => {
    parts.push(b);
    cursor += b.byteLength;
  };
  push(enc("%PDF-1.4\n"));
  const addObj = (id: number, body: Uint8Array[]) => {
    offsets[id] = cursor;
    push(enc(`${id} 0 obj\n`));
    for (const b of body) push(b);
    push(enc("\nendobj\n"));
  };
  addObj(1, [enc("<< /Type /Catalog /Pages 2 0 R >>")]);
  addObj(2, [enc("<< /Type /Pages /Kids [3 0 R] /Count 1 >>")]);
  addObj(3, [
    enc(
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>",
    ),
  ]);
  addObj(4, [enc(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`)]);
  const filter = opts.flate ? " /Filter /FlateDecode" : "";
  const smask = opts.hasSmask ? " /SMask 6 0 R" : "";
  addObj(5, [
    enc(
      `<< /Type /XObject /Subtype /Image /Width ${opts.width} /Height ${opts.height} /ColorSpace /DeviceRGB /BitsPerComponent 8${filter}${smask} /Length ${payload.byteLength} >>\nstream\n`,
    ),
    payload,
    enc("\nendstream"),
  ]);
  const count = opts.hasSmask ? 6 : 5;
  if (opts.hasSmask) {
    const mask = new Uint8Array(opts.width * opts.height).fill(255);
    addObj(6, [
      enc(
        `<< /Type /XObject /Subtype /Image /Width ${opts.width} /Height ${opts.height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Length ${mask.byteLength} >>\nstream\n`,
      ),
      mask,
      enc("\nendstream"),
    ]);
  }
  const xrefOff = cursor;
  let xref = `xref\n0 ${count + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= count; i++) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  push(enc(`${xref}trailer\n<< /Size ${count + 1} /Root 1 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`));
  const out = new Uint8Array(cursor);
  let p = 0;
  for (const part of parts) {
    out.set(part, p);
    p += part.byteLength;
  }
  return out;
}

describe("Phase 32.3 — PDF image downsampling, Flate recompression & Linearized header", () => {
  it("encodes valid RFC 1950 zlib streams decodable by Node zlib.inflateSync", () => {
    const sample = new TextEncoder().encode("Vellum PDF optimizer! ".repeat(80));
    const compressed = zlibDeflateSync(sample);
    expect(compressed.byteLength).toBeLessThan(sample.byteLength);
    expect(Array.from(inflateSync(compressed))).toEqual(Array.from(sample));
  });

  it("bilinearly downsamples RGB pixel buffers preserving channel gradients", () => {
    const src = new Uint8Array([0, 0, 0, 255, 0, 0, 0, 255, 0, 255, 255, 255]);
    const out = bilinearDownsample(src, 2, 2, 1, 1, 3);
    expect(Array.from(out)).toEqual([0, 0, 0]);
  });

  it("downsamples and Flate-recompresses uncompressed PDF images and sets Linearized /T and /N", () => {
    const pdf = buildPdfWithImage({ width: 320, height: 320, placedPt: 144 });
    const res = optimizePdfBytes(pdf, { downsampleDpi: 72, linearize: true });
    expect(res.downsampledImageCount).toBe(1);
    expect(res.optimizedSize).toBeLessThan(res.originalSize * 0.35);
    expect(res.linearized).toBe(true);
    const txt = decodeRawLatin1(res.bytes);
    expect(txt).toContain("/Linearized 1");
    expect(txt).toContain("/Width 144");
    expect(txt).toContain("/Filter /FlateDecode");
  });

  it("skips images with /SMask to preserve alpha compositing", () => {
    const pdf = buildPdfWithImage({ width: 200, height: 200, hasSmask: true });
    const res = optimizePdfBytes(pdf, { downsampleDpi: 72 });
    expect(res.downsampledImageCount).toBe(0);
  });

  it("async optimizer decodes and downsamples /FlateDecode PDF images", async () => {
    const pdf = buildPdfWithImage({ width: 360, height: 360, flate: true, placedPt: 144 });
    const res = await optimizePdfBytesAsync(pdf, { downsampleDpi: 72 });
    expect(res.downsampledImageCount).toBe(1);
    expect(res.optimizedSize).toBeLessThan(res.originalSize);
  });
});

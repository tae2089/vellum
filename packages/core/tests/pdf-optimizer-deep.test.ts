import { describe, expect, it } from "vitest";
import { parseIndirectObjects } from "../src/pdf-object-parser.js";
import { optimizePdfBytes } from "../src/pdf-optimizer.js";
import { deduplicatePdfStreams } from "../src/pdf-optimizer-gc.js";

function makePdfWithDuplicateStreams(): Uint8Array {
  const streamData = "BT /F1 12 Tf 72 720 Td (Identical Page Content Stream) Tj ET";
  const len = streamData.length;
  const objs = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 5 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 6 0 R >>\nendobj\n",
    `5 0 obj\n<< /Length ${len} >>\nstream\n${streamData}\nendstream\nendobj\n`,
    `6 0 obj\n<< /Length ${len} >>\nstream\n${streamData}\nendstream\nendobj\n`,
    "7 0 obj\n<< /Orphan (unused garbage object that should be dropped) >>\nendobj\n",
  ];
  let out = "%PDF-1.4\n";
  const offs = [0];
  for (const o of objs) {
    offs.push(out.length);
    out += o;
  }
  const xref = out.length;
  out += `xref\n0 ${offs.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offs.length; i++) out += `${String(offs[i]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${offs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

describe("Slice 27.3 deep PDF optimizer (#347)", () => {
  it("deduplicates identical stream objects and remaps references", () => {
    const parsed = parseIndirectObjects(makePdfWithDuplicateStreams());
    const result = deduplicatePdfStreams(parsed);
    expect(result.deduplicatedStreamCount).toBe(1);
    expect(result.remap.get(6)).toBe(5);
    const page2 = new TextDecoder("latin1").decode(
      result.objects.find((o) => o.objectNumber === 4)?.bodyBytes ?? new Uint8Array(),
    );
    expect(page2).toContain("/Contents 5 0 R");
  });

  it("removes orphan objects, deduplicates streams, and shrinks PDF size", () => {
    const raw = makePdfWithDuplicateStreams();
    const optimized = optimizePdfBytes(raw);
    expect(optimized.removedObjectCount).toBe(1);
    expect(optimized.deduplicatedStreamCount).toBe(1);
    expect(optimized.optimizedSize).toBeLessThan(optimized.originalSize);
    const text = new TextDecoder("latin1").decode(optimized.bytes);
    expect(text).not.toContain("/Orphan");
    expect(text).toContain("Identical Page Content Stream");
    expect(text).toContain("/Contents 5 0 R");
  });
});

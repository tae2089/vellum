import { describe, expect, it } from "vitest";
import { optimizePdfBytes } from "../src/pdf-optimizer.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("latin1");

const SAMPLE_WITH_UNUSED = `%PDF-1.7
1 0 obj
% Catalog comment
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Kids [ 3 0 R ] /Count 1 >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /MediaBox [ 0 0 612 792 ] >>
endobj
4 0 obj
<< /Unused (This large unreachable object should be removed during PDF optimization ${"x".repeat(200)}) >>
endobj
5 0 obj
<< /Author (Vellum) >>
endobj
xref
0 6
0000000000 65535 f 
0000000009 00000 n 
0000000078 00000 n 
0000000136 00000 n 
0000000210 00000 n 
0000000510 00000 n 
trailer
<< /Size 6 /Root 1 0 R /Info 5 0 R >>
startxref
550
%%EOF
`;

describe("optimizePdfBytes", () => {
  it("prunes unreachable indirect objects, strips comments, and reduces size", () => {
    const input = encoder.encode(SAMPLE_WITH_UNUSED);
    const result = optimizePdfBytes(input, { removeUnusedObjects: true });

    expect(result.removedObjectCount).toBe(1);
    expect(result.optimizedSize).toBeLessThan(result.originalSize);
    expect(result.linearized).toBe(false);

    const out = decoder.decode(result.bytes);
    expect(out.startsWith("%PDF-1.7")).toBe(true);
    expect(out).toContain("/Root 1 0 R");
    expect(out).toContain("/Info 5 0 R");
    expect(out).not.toContain("/Unused");
    expect(out).not.toContain("Catalog comment");
    expect(out).toContain("xref\n");
    expect(out.trimEnd().endsWith("%%EOF")).toBe(true);
  });

  it("emits a /Linearized 1 header dictionary when linearize is enabled", () => {
    const input = encoder.encode(SAMPLE_WITH_UNUSED);
    const result = optimizePdfBytes(input, { linearize: true, removeUnusedObjects: true });

    expect(result.linearized).toBe(true);
    const out = decoder.decode(result.bytes);
    expect(out).toContain("/Linearized 1");
    expect(out).toContain(`/L ${String(result.bytes.byteLength).padStart(10, "0")}`);
    expect(out.trimEnd().endsWith("%%EOF")).toBe(true);
  });

  it("preserves unreachable objects when removeUnusedObjects is false", () => {
    const input = encoder.encode(SAMPLE_WITH_UNUSED);
    const result = optimizePdfBytes(input, { removeUnusedObjects: false });

    expect(result.removedObjectCount).toBe(0);
    expect(decoder.decode(result.bytes)).toContain("/Unused");
  });
});

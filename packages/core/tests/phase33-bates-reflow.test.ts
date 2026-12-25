import { describe, expect, it } from "vitest";
import {
  applyHeadersFootersAndBates,
  formatBatesNumber,
  interpolateStampTokens,
} from "../src/pdf-bates-stamp.js";

function buildTwoPagePdf(): Uint8Array {
  const enc = (s: string) => new TextEncoder().encode(s);
  const parts: Uint8Array[] = [];
  const offsets: number[] = [0];
  let cur = 0;
  const push = (b: Uint8Array) => {
    parts.push(b);
    cur += b.byteLength;
  };
  push(enc("%PDF-1.4\n"));
  const add = (id: number, body: string) => {
    offsets[id] = cur;
    push(enc(`${id} 0 obj\n${body}\nendobj\n`));
  };
  add(1, "<< /Type /Catalog /Pages 2 0 R >>");
  add(2, "<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>");
  add(
    3,
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents 4 0 R >>",
  );
  const c1 = "BT /F1 18 Tf 72 700 Td (Page One Body) Tj ET";
  add(4, `<< /Length ${c1.length} >>\nstream\n${c1}\nendstream`);
  add(
    5,
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents 6 0 R >>",
  );
  const c2 = "BT /F1 18 Tf 72 700 Td (Page Two Body) Tj ET";
  add(6, `<< /Length ${c2.length} >>\nstream\n${c2}\nendstream`);
  add(7, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const xrefOff = cur;
  let xref = "xref\n0 8\n0000000000 65535 f \n";
  for (let i = 1; i <= 7; i++) xref += `${String(offsets[i] ?? 0).padStart(10, "0")} 00000 n \n`;
  push(enc(`${xref}trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`));
  const out = new Uint8Array(cur);
  let p = 0;
  for (const part of parts) {
    out.set(part, p);
    p += part.byteLength;
  }
  return out;
}

describe("Phase 33.1 — PDF headers, footers & Bates numbering", () => {
  it("formats zero-padded Bates labels and interpolates page/total/bates tokens", () => {
    expect(formatBatesNumber(0, { prefix: "DOC-", startNumber: 1, digits: 6 })).toBe("DOC-000001");
    expect(formatBatesNumber(11, { prefix: "EX-", suffix: "-A", startNumber: 5, digits: 4 })).toBe(
      "EX-0016-A",
    );
    expect(interpolateStampTokens("Page {page}/{total} ({bates})", 2, 10, "DOC-000002")).toBe(
      "Page 2/10 (DOC-000002)",
    );
  });

  it("appends non-destructive incremental update with headers, footers, and Bates stamps", () => {
    const src = buildTwoPagePdf();
    const res = applyHeadersFootersAndBates(src, {
      prefix: "VEL-",
      startNumber: 100,
      digits: 6,
      position: "bottom-right",
      headerLeft: "CONFIDENTIAL",
      footerLeft: "Page {page} of {total}",
    });

    expect(res.pageCount).toBe(2);
    expect(res.batesLabels).toEqual(["VEL-000100", "VEL-000101"]);
    expect(res.warnings).toEqual([]);
    expect(res.bytes.byteLength).toBeGreaterThan(src.byteLength);

    const text = new TextDecoder("utf-8").decode(res.bytes);
    expect(text.startsWith("%PDF-1.4")).toBe(true);
    expect(text).toContain("Page One Body");
    expect(text).toContain("Page Two Body");
    expect(text).toContain("CONFIDENTIAL");
    expect(text).toContain("Page 1 of 2");
    expect(text).toContain("Page 2 of 2");
    expect(text).toContain("VEL-000100");
    expect(text).toContain("VEL-000101");
    expect(text).toContain("/Prev ");
  });
});

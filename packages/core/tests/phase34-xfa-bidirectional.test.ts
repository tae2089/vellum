import { describe, expect, it } from "vitest";
import { detectXfaInPdf, parseXfaXml } from "../src/xfa-parser.js";
import {
  extractXfaXmlFromPdf,
  saveXfaValuesToPdf,
  updateXfaDatasetsXml,
} from "../src/xfa-writer.js";

function buildXfaPdf(xfaXml: string): Uint8Array {
  const enc = (s: string) => new TextEncoder().encode(s);
  const xmlBytes = enc(xfaXml);
  const parts: Uint8Array[] = [];
  const offsets: number[] = [0];
  let cur = 0;
  const push = (b: Uint8Array) => {
    parts.push(b);
    cur += b.byteLength;
  };
  push(enc("%PDF-1.7\n"));
  const add = (id: number, body: Uint8Array[]) => {
    offsets[id] = cur;
    push(enc(`${id} 0 obj\n`));
    for (const b of body) push(b);
    push(enc("\nendobj\n"));
  };
  add(1, [enc("<< /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >>")]);
  add(2, [enc("<< /Type /Pages /Kids [3 0 R] /Count 1 >>")]);
  add(3, [enc("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>")]);
  add(4, [enc("<< /Fields [] /XFA [(datasets) 5 0 R] >>")]);
  add(5, [enc(`<< /Length ${xmlBytes.byteLength} >>\nstream\n`), xmlBytes, enc("\nendstream")]);
  const xrefOff = cur;
  let xref = "xref\n0 6\n0000000000 65535 f \n";
  for (let i = 1; i <= 5; i++) xref += `${String(offsets[i] ?? 0).padStart(10, "0")} 00000 n \n`;
  push(enc(`${xref}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`));
  const out = new Uint8Array(cur);
  let p = 0;
  for (const part of parts) {
    out.set(part, p);
    p += part.byteLength;
  }
  return out;
}

describe("Phase 34.2 — Bidirectional XFA datasets editing & PDF save", () => {
  const sampleXfa = `<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
    <template><subform name="form1">
      <field name="applicant"><caption>신청인</caption><ui><textEdit/></ui></field>
      <field name="department"><caption>부서</caption><ui><textEdit/></ui></field>
      <field name="amount"><caption>신청 금액</caption><ui><numericEdit/></ui></field>
    </subform></template>
    <xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">
      <xfa:data><form1><applicant>홍길동</applicant><department>개발팀</department></form1></xfa:data>
    </xfa:datasets>
  </xdp:xdp>`;

  it("updates existing values, inserts missing fields, and escapes XML safely", () => {
    const next = updateXfaDatasetsXml(sampleXfa, {
      applicant: '김철수 <Team & "Co">',
      amount: "1500000",
    });
    expect(next).toContain("김철수 &lt;Team &amp; &quot;Co&quot;&gt;");
    expect(next).toContain("<amount>1500000</amount>");
    expect(next).toContain("<department>개발팀</department>");
    expect(next).toContain("<template>");
  });

  it("roundtrips XFA edits through incremental PDF save and reload", () => {
    const src = buildXfaPdf(sampleXfa);
    expect(detectXfaInPdf(src)).toBe(true);

    const saved = saveXfaValuesToPdf(src, {
      applicant: "이영희",
      department: "PDF 엔진팀",
      amount: "2400000",
    });
    expect(saved.updatedObjectNumber).toBe(5);
    expect(detectXfaInPdf(saved.bytes)).toBe(true);

    const reloadedXml = extractXfaXmlFromPdf(saved.bytes);
    expect(reloadedXml).not.toBeNull();
    const parsed = parseXfaXml(reloadedXml ?? "");
    expect(parsed.isXfa).toBe(true);
    const byName = Object.fromEntries(parsed.fields.map((f) => [f.name, f.value]));
    expect(byName.applicant).toBe("이영희");
    expect(byName.department).toBe("PDF 엔진팀");
    expect(byName.amount).toBe("2400000");
  });
});

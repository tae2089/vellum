import { describe, expect, it } from "vitest";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { evaluateXfaRules } from "../src/xfa-dynamic.js";
import { parseXfaXml } from "../src/xfa-parser.js";
import {
  extractXfaXmlFromPdf,
  saveXfaValuesToPdf,
  updateXfaDatasetsXml,
} from "../src/xfa-writer.js";

function buildXfaPdf(xml: string, trailerExtra = ""): Uint8Array {
  const xmlBytes = new TextEncoder().encode(xml);
  const parts = [
    "%PDF-1.7\n",
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm << /XFA [(datasets) 4 0 R] >> >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>\nendobj\n",
  ];
  let out = parts[0] ?? "";
  const offs = [0];
  for (let i = 1; i < parts.length; i++) {
    offs.push(out.length);
    out += parts[i] ?? "";
  }
  offs.push(out.length);
  const head = encodeRawLatin1(`${out}4 0 obj\n<< /Length ${xmlBytes.byteLength} >>\nstream\n`);
  let tailStr = `\nendstream\nendobj\n`;
  if (trailerExtra.includes("/Info 5 0 R")) {
    offs.push(head.byteLength + xmlBytes.byteLength + tailStr.length);
    tailStr += "5 0 obj\n<< /Title (Example) >>\nendobj\n";
  }
  const xrefOff = head.byteLength + xmlBytes.byteLength + tailStr.length;
  let xref = `${tailStr}xref\n0 ${offs.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offs.length; i++) {
    xref += `${String(offs[i]).padStart(10, "0")} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${offs.length} /Root 1 0 R ${trailerExtra}>>\nstartxref\n${xrefOff}\n%%EOF\n`;
  const tail = encodeRawLatin1(xref);
  const res = new Uint8Array(head.byteLength + xmlBytes.byteLength + tail.byteLength);
  res.set(head, 0);
  res.set(xmlBytes, head.byteLength);
  res.set(tail, head.byteLength + xmlBytes.byteLength);
  return res;
}

describe("PR 8 — XFA parser, writer, calculation & security hardening", () => {
  it("#1007 skips XML comments when reading and updating <xfa:data>", () => {
    const xml =
      "<xfa:datasets><!--<xfa:data><amount>5</amount></xfa:data>--><xfa:data><amount>10</amount></xfa:data></xfa:datasets>";
    const pdf = buildXfaPdf(xml);
    const saved = saveXfaValuesToPdf(pdf, { amount: "99" });
    const roundtrip = extractXfaXmlFromPdf(saved.bytes) ?? "";
    expect(roundtrip).toContain("<!--<xfa:data><amount>5</amount></xfa:data>-->");
    expect(roundtrip).toContain("<xfa:data><amount>99</amount></xfa:data>");
    const parsed = parseXfaXml(roundtrip);
    expect(parsed.fields.find((f) => f.name === "amount")?.value).toBe("99");
  });

  it("#1008 refuses overwriting a parent group element containing children", () => {
    const xml =
      "<xfa:datasets><xfa:data><amount><net>200</net><tax>10</tax></amount></xfa:data></xfa:datasets>";
    expect(() => updateXfaDatasetsXml(xml, { amount: "20" })).toThrow(/group field "amount"/);
    const ok = updateXfaDatasetsXml(xml, { net: "20" });
    expect(ok).toContain("<net>20</net>");
    expect(ok).toContain("<tax>10</tax>");
  });

  it("#1009 preserves attributes when expanding self-closing tags", () => {
    const xml = '<xfa:datasets><xfa:data><amount unit="USD"/></xfa:data></xfa:datasets>';
    const updated = updateXfaDatasetsXml(xml, { amount: "20" });
    expect(updated).toBe(
      '<xfa:datasets><xfa:data><amount unit="USD">20</amount></xfa:data></xfa:datasets>',
    );
  });

  it("#1010 rejects XML 1.0 illegal vertical tab while preserving horizontal tab", () => {
    const xml = "<xfa:datasets><xfa:data><amount>1</amount></xfa:data></xfa:datasets>";
    const pdf = buildXfaPdf(xml);
    expect(() => saveXfaValuesToPdf(pdf, { amount: "a\u000bb" })).toThrow(/control character/);
    const ok = saveXfaValuesToPdf(pdf, { amount: "a\tb" });
    expect(parseXfaXml(ok.updatedXml).fields.find((f) => f.name === "amount")?.value).toBe("a\tb");
  });

  it("#1011 keeps CDATA as field text and handles > inside quoted attributes", () => {
    const cdataXml =
      "<xfa:datasets><xfa:data><note><![CDATA[<amount>1</amount>]]></note><amount>2</amount></xfa:data></xfa:datasets>";
    const cdataRes = parseXfaXml(updateXfaDatasetsXml(cdataXml, { amount: "20" }));
    expect(cdataRes.fields).toHaveLength(2);
    expect(cdataRes.fields.find((f) => f.name === "note")?.value).toBe("<amount>1</amount>");
    expect(cdataRes.fields.find((f) => f.name === "amount")?.value).toBe("20");

    const gtAttrXml =
      '<xfa:datasets><xfa:data><amount note="a > b">1</amount></xfa:data></xfa:datasets>';
    const gtRes = parseXfaXml(updateXfaDatasetsXml(gtAttrXml, { amount: "20" }));
    expect(gtRes.fields.find((f) => f.name === "amount")?.value).toBe("20");
  });

  it("#1012 handles inner <data> group without truncating trailing fields", () => {
    const xml =
      "<xfa:datasets><xfa:data><data><amount>1</amount></data><note>ok</note></xfa:data></xfa:datasets>";
    const updated = updateXfaDatasetsXml(xml, { note: "new" });
    const parsed = parseXfaXml(updated);
    expect(parsed.fields.find((f) => f.name === "amount")?.value).toBe("1");
    expect(parsed.fields.find((f) => f.name === "note")?.value).toBe("new");
  });

  it("#1013 rejects ambiguous unqualified column refs independent of table insertion order", () => {
    const a = { name: "a", columns: ["amount"], rows: [{ amount: 10 }] };
    const b = { name: "b", columns: ["amount"], rows: [{ amount: 90 }] };
    const rule = [{ kind: "calculate" as const, targetField: "out", expression: "Sum(amount)" }];

    const r1 = evaluateXfaRules({ values: { out: 77, amount: 40 }, tables: { a, b } }, rule);
    const r2 = evaluateXfaRules({ values: { out: 77, amount: 40 }, tables: { b, a } }, rule);
    expect(r1.errors.out).toMatch(/Ambiguous XFA column reference/);
    expect(r2.errors.out).toMatch(/Ambiguous XFA column reference/);
    expect(r1.values.out).toBe(77);
    expect(r2.values.out).toBe(77);

    const explicit = evaluateXfaRules({ values: { out: 77 }, tables: { a, b } }, [
      { kind: "calculate", targetField: "out", expression: "Sum(b.amount)" },
    ]);
    expect(explicit.errors).toEqual({});
    expect(explicit.values.out).toBe(90);
  });

  it("#1014 rejects Infinity/overflow in intermediate and final calculations, preserving prior value", () => {
    const r1 = evaluateXfaRules({ values: { out: 77, big: 1e308 } }, [
      { kind: "calculate", targetField: "out", expression: "big * 2" },
    ]);
    expect(r1.errors.out).toMatch(/Non-finite/);
    expect(r1.values.out).toBe(77);

    const r2 = evaluateXfaRules({ values: { out: 77, big: 1e308 } }, [
      { kind: "calculate", targetField: "out", expression: "big * 2 + 1" },
    ]);
    expect(r2.errors.out).toMatch(/Non-finite/);
    expect(r2.values.out).toBe(77);

    const ok = evaluateXfaRules({ values: { out: 77, big: 1e308 } }, [
      { kind: "calculate", targetField: "out", expression: "big / 2" },
    ]);
    expect(ok.errors).toEqual({});
    expect(ok.values.out).toBe(5e307);
  });

  it("#1016 rejects encrypted PDFs and preserves /Info and /ID in trailer on save", () => {
    const xml = "<xfa:datasets><xfa:data><amount>1</amount></xfa:data></xfa:datasets>";
    const encPdf = buildXfaPdf(xml, "/Encrypt 5 0 R ");
    expect(() => saveXfaValuesToPdf(encPdf, { amount: "2" })).toThrow(/encrypted/i);

    const plainWithMeta = buildXfaPdf(
      xml,
      "/Info 5 0 R /ID [<00112233445566778899AABBCCDDEEFF> <00112233445566778899AABBCCDDEEFF>] ",
    );
    const saved = saveXfaValuesToPdf(plainWithMeta, { amount: "42" });
    const tail = decodeRawLatin1(saved.bytes).slice(-240);
    expect(tail).toContain("/Info 5 0 R");
    expect(tail).toContain("/ID [<00112233445566778899AABBCCDDEEFF> <");
    expect(
      parseXfaXml(extractXfaXmlFromPdf(saved.bytes) ?? "").fields.find((f) => f.name === "amount")
        ?.value,
    ).toBe("42");
  });
});

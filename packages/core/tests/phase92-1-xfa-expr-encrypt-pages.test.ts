import { describe, expect, it } from "vitest";
import { VellumError } from "../src/errors.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { convertXfaToAcroFormPdf, MAX_XFA_ADDED_PAGES } from "../src/xfa-convert.js";
import { evaluateXfaRules } from "../src/xfa-dynamic.js";
import { saveXfaValuesToPdf } from "../src/xfa-writer.js";

function buildXfaPdf(xml: string, options?: { pages?: number; trailerExtra?: string }): Uint8Array {
  const pageCount = options?.pages ?? 1;
  const trailerExtra = options?.trailerExtra ?? "";
  const xmlBytes = new TextEncoder().encode(xml);
  const pageObjNums = Array.from({ length: pageCount }, (_, i) => 3 + i);
  const xfaObjNum = 3 + pageCount;
  const parts: string[] = [
    "%PDF-1.7\n",
    `1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [] /XFA ${xfaObjNum} 0 R >> >>\nendobj\n`,
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(" ")}] /Count ${pageCount} >>\nendobj\n`,
    ...pageObjNums.map(
      (n) => `${n} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\n`,
    ),
  ];
  let out = parts[0] ?? "";
  const offs = [0];
  for (let i = 1; i < parts.length; i++) {
    offs.push(out.length);
    out += parts[i] ?? "";
  }
  offs.push(out.length);
  const head = encodeRawLatin1(
    `${out}${xfaObjNum} 0 obj\n<< /Length ${xmlBytes.byteLength} >>\nstream\n`,
  );
  const tailStr = "\nendstream\nendobj\n";
  const xrefOff = head.byteLength + xmlBytes.byteLength + tailStr.length;
  let xref = `${tailStr}xref\n0 ${offs.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offs.length; i++) {
    xref += `${String(offs[i]).padStart(10, "0")} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${offs.length} /Root 1 0 R ${trailerExtra}>>\nstartxref\n${xrefOff}\n%%EOF\n`;
  const tail = encodeRawLatin1(xref);
  const bytes = new Uint8Array(head.byteLength + xmlBytes.byteLength + tail.byteLength);
  bytes.set(head, 0);
  bytes.set(xmlBytes, head.byteLength);
  bytes.set(tail, head.byteLength + xmlBytes.byteLength);
  return bytes;
}

describe("Phase 92-1 (#1373): parenthesized XFA comparisons & malformed multi-dot numbers", () => {
  it("evaluates parenthesized comparison expressions identically to unparenthesized forms", () => {
    const baseState = { values: { qty: 4, total: 100, status: "open" } };
    const cases: Array<{ expression: string; expected: "visible" | "hidden" }> = [
      { expression: "qty > 3", expected: "visible" },
      { expression: "(qty) > (3)", expected: "visible" },
      { expression: "(qty > 3)", expected: "visible" },
      { expression: "(qty > 5)", expected: "hidden" },
      { expression: "((qty > 3))", expected: "visible" },
      { expression: "((qty > 5))", expected: "hidden" },
      { expression: "((qty + 2) >= 6)", expected: "visible" },
      { expression: "((qty + 1) >= 6)", expected: "hidden" },
      { expression: '(status == "open")', expected: "visible" },
      { expression: '(status != "open")', expected: "hidden" },
      { expression: "(qty > 3) == (qty > 2)", expected: "visible" },
      { expression: "(qty > 3) == (qty > 5)", expected: "hidden" },
    ];
    for (const tc of cases) {
      const res = evaluateXfaRules(baseState, [
        { kind: "visible", targetField: "discount", expression: tc.expression },
      ]);
      expect(res.errors, tc.expression).toEqual({});
      expect(res.visibility.discount, tc.expression).toBe(tc.expected);
    }

    const unclosed = evaluateXfaRules(baseState, [
      { kind: "visible", targetField: "discount", expression: "(qty > 3" },
    ]);
    expect(unclosed.errors.discount).toMatch(/Unclosed '\('/);
    expect(unclosed.visibility.discount).toBeUndefined();
  });

  it("rejects malformed multi-dot numeric tokens while preserving existing total=100", () => {
    const badExprs = ["1.2.3 * 10", "1..5 + 1", "1.2.3", "1..5", "1. + 1", "..5 + 1"];
    for (const expression of badExprs) {
      const res = evaluateXfaRules({ values: { qty: 4, total: 100 } }, [
        { kind: "calculate", targetField: "total", expression },
      ]);
      expect(res.values.total, expression).toBe(100);
      expect(res.errors.total, expression).toBeTruthy();
    }
  });

  it("continues evaluating valid decimals and parenthesized arithmetic alongside errors", () => {
    const res = evaluateXfaRules({ values: { qty: 4, total: 100 } }, [
      { kind: "calculate", targetField: "total", expression: "1.2.3 * 10" },
      { kind: "calculate", targetField: "decMul", expression: "1.5 * 10" },
      { kind: "calculate", targetField: "leadDot", expression: ".5 * 10" },
      { kind: "calculate", targetField: "decAdd", expression: "0.25 + 0.75" },
      { kind: "calculate", targetField: "parenArith", expression: "(1.5 + 2.5) * 10" },
      { kind: "calculate", targetField: "nestedArith", expression: "(10 + 2) / (1 + 2)" },
      { kind: "calculate", targetField: "negParen", expression: "-(1.5 + 0.5)" },
      { kind: "calculate", targetField: "boolCalc", expression: "(qty > 3)" },
    ]);
    expect(res.values.total).toBe(100);
    expect(res.errors.total).toMatch(/Invalid number "1\.2\.3"/);
    expect(res.values.decMul).toBe(15);
    expect(res.values.leadDot).toBe(5);
    expect(res.values.decAdd).toBe(1);
    expect(res.values.parenArith).toBe(40);
    expect(res.values.nestedArith).toBe(4);
    expect(res.values.negParen).toBe(-2);
    expect(res.values.boolCalc).toBe(1);
  });
});

describe("Phase 92-1 (#1608): encryption guard & added-page cap for XFA conversion", () => {
  const sampleXml =
    '<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">' +
    '<template><subform name="form1"><field name="total"><ui><numericEdit/></ui></field></subform></template>' +
    "<xfa:datasets><xfa:data><total>100</total></xfa:data></xfa:datasets></xdp:xdp>";

  it("rejects encrypted PDFs before conversion using assertUnencryptedPdf without mutation", () => {
    const encryptedWithFields = buildXfaPdf(sampleXml, { trailerExtra: "/Encrypt 9 0 R " });
    const snapshot1 = encryptedWithFields.slice();
    expect(() => convertXfaToAcroFormPdf(encryptedWithFields)).toThrowError(VellumError);
    expect(() => convertXfaToAcroFormPdf(encryptedWithFields)).toThrow(/encrypted/i);
    expect(() => saveXfaValuesToPdf(encryptedWithFields, { total: "200" })).toThrow(/encrypted/i);
    expect(encryptedWithFields).toEqual(snapshot1);

    const fieldlessEncrypted = buildXfaPdf(
      '<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><template/></xdp:xdp>',
      { trailerExtra: "/Encrypt 9 0 R " },
    );
    const snapshot2 = fieldlessEncrypted.slice();
    expect(() => convertXfaToAcroFormPdf(fieldlessEncrypted)).toThrow(/encrypted/i);
    expect(fieldlessEncrypted).toEqual(snapshot2);

    const inlineEncrypt = buildXfaPdf(sampleXml, {
      trailerExtra: "/Encrypt << /Filter /Standard >> ",
    });
    const snapshot3 = inlineEncrypt.slice();
    expect(() => convertXfaToAcroFormPdf(inlineEncrypt)).toThrow(/encrypted/i);
    expect(inlineEncrypt).toEqual(snapshot3);
  });

  it("caps added overflow pages and throws VellumError when exceeded", () => {
    const makePageAreaXml = (pageAreas: number) =>
      '<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><template>' +
      "<pageArea/>".repeat(pageAreas) +
      '<subform name="f"><field name="a" x="10pt" y="10pt" w="100pt" h="20pt"><ui><textEdit/></ui></field></subform>' +
      "</template></xdp:xdp>";

    const overLimit = buildXfaPdf(makePageAreaXml(MAX_XFA_ADDED_PAGES + 2));
    const snapshot = overLimit.slice();
    try {
      convertXfaToAcroFormPdf(overLimit);
      expect.unreachable("Expected convertXfaToAcroFormPdf to throw");
    } catch (err) {
      expect(err).toBeInstanceOf(VellumError);
      expect((err as VellumError).code).toBe("PDF_DATA_LIMIT_EXCEEDED");
      expect((err as VellumError).details).toEqual({
        kind: "xfa-added-pages",
        limit: MAX_XFA_ADDED_PAGES,
      });
    }
    expect(overLimit).toEqual(snapshot);

    // Exactly at MAX_XFA_ADDED_PAGES succeeds (1 base page + MAX_XFA_ADDED_PAGES added).
    const atLimit = buildXfaPdf(makePageAreaXml(MAX_XFA_ADDED_PAGES + 1));
    const ok = convertXfaToAcroFormPdf(atLimit);
    expect(ok.convertedCount).toBe(1);
    expect(ok.summary.overflowPageCount).toBe(MAX_XFA_ADDED_PAGES);
    expect(decodeRawLatin1(ok.bytes)).toContain(`/Count ${MAX_XFA_ADDED_PAGES + 1}`);
  });

  it("preserves valid multi-page XFA conversions (existing pages and overflow pages)", () => {
    const twoPageXml =
      '<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><template>' +
      "<pageArea/>" +
      '<subform name="p1"><field name="f1" x="20pt" y="20pt" w="120pt" h="24pt"><ui><textEdit/></ui></field></subform>' +
      "<pageArea/>" +
      '<subform name="p2"><field name="f2" x="20pt" y="20pt" w="120pt" h="24pt"><ui><textEdit/></ui></field></subform>' +
      "</template><xfa:datasets><xfa:data><f1>Alpha</f1><f2>Beta</f2></xfa:data></xfa:datasets></xdp:xdp>";
    const twoPageRes = convertXfaToAcroFormPdf(buildXfaPdf(twoPageXml, { pages: 2 }));
    expect(twoPageRes.convertedCount).toBe(2);
    expect(twoPageRes.summary.overflowPageCount).toBe(0);
    const twoPageRaw = decodeRawLatin1(twoPageRes.bytes);
    expect(twoPageRaw).toContain("/Count 2");
    expect(twoPageRaw).toContain("Alpha");
    expect(twoPageRaw).toContain("Beta");
    expect(twoPageRaw).not.toContain("/XFA");

    const fallbackFields = Array.from(
      { length: 45 },
      (_, i) => `<field name="field_${i + 1}"><ui><textEdit/></ui></field>`,
    ).join("");
    const overflowXml = `<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><template><subform name="f">${fallbackFields}</subform></template></xdp:xdp>`;
    const overflowRes = convertXfaToAcroFormPdf(buildXfaPdf(overflowXml, { pages: 1 }));
    expect(overflowRes.convertedCount).toBe(45);
    expect(overflowRes.summary.overflowPageCount).toBe(2);
    expect(overflowRes.warnings.some((w) => w.includes("Added 2 overflow page(s)"))).toBe(true);
    expect(decodeRawLatin1(overflowRes.bytes)).toContain("/Count 3");
  });
});

import { describe, expect, it } from "vitest";
import {
  addXfaRepeatingRow,
  convertXfaToAcroFormPdf,
  evaluateXfaRules,
  removeXfaRepeatingRow,
  type XfaRepeatingTable,
} from "../src/index.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";

function makeXfaSamplePdf(xml?: string): Uint8Array {
  const xfaXml =
    xml ??
    '<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">' +
      '<template><subform name="form1">' +
      '<field name="applicant"><caption>Applicant</caption><ui><textEdit/></ui></field>' +
      '<field name="approved"><caption>Approved</caption><ui><checkButton/></ui></field>' +
      '<field name="total"><caption>Total</caption><ui><numericEdit/></ui></field>' +
      "</subform></template>" +
      "<xfa:datasets><xfa:data><applicant>Kim Minho</applicant><approved>Yes</approved><total>1500</total></xfa:data></xfa:datasets>" +
      "</xdp:xdp>";
  const parts: string[] = [
    "%PDF-1.7\n",
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [] /XFA 5 0 R >> >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>\nendobj\n",
    "4 0 obj\n<< /Length 44 >>\nstream\nBT /F1 12 Tf 48 730 Td (XFA Form) Tj ET\nendstream\nendobj\n",
    `5 0 obj\n<< /Length ${xfaXml.length} >>\nstream\n${xfaXml}\nendstream\nendobj\n`,
  ];
  let offset = parts[0]?.length ?? 0;
  const offs: number[] = [0];
  for (let i = 1; i < parts.length; i++) {
    offs.push(offset);
    offset += parts[i]?.length ?? 0;
  }
  const xref =
    `xref\n0 ${offs.length}\n0000000000 65535 f \n` +
    offs
      .slice(1)
      .map((o) => `${String(o).padStart(10, "0")} 00000 n \n`)
      .join("") +
    `trailer\n<< /Size ${offs.length} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`;
  return encodeRawLatin1(parts.join("") + xref);
}

describe("phase 36.2 XFA dynamic runtime & AcroForm conversion", () => {
  it("evaluates Sum, arithmetic, and conditional visibility safely without eval", () => {
    let table: XfaRepeatingTable = {
      name: "items",
      columns: ["label", "amount"],
      rows: [{ label: "Design", amount: 400 }],
    };
    table = addXfaRepeatingRow(table, { label: "Engineering", amount: 750 });
    expect(table.rows).toHaveLength(2);

    const rules = [
      { targetField: "subtotal", kind: "calculate" as const, expression: "Sum(items.amount)" },
      { targetField: "grandTotal", kind: "calculate" as const, expression: "subtotal * (1 + tax)" },
      { targetField: "vpApproval", kind: "visible" as const, expression: "grandTotal >= 1000" },
      { targetField: "autoApprove", kind: "visible" as const, expression: "grandTotal < 1000" },
    ];
    const eval1 = evaluateXfaRules({ values: { tax: 0.1 }, tables: { items: table } }, rules);
    expect(eval1.values.subtotal).toBe(1150);
    expect(eval1.values.grandTotal).toBeCloseTo(1265, 5);
    expect(eval1.visibility.vpApproval).toBe("visible");
    expect(eval1.visibility.autoApprove).toBe("hidden");

    const trimmed = removeXfaRepeatingRow(table, 1);
    const eval2 = evaluateXfaRules({ values: { tax: 0.1 }, tables: { items: trimmed } }, rules);
    expect(eval2.values.subtotal).toBe(400);
    expect(eval2.visibility.vpApproval).toBe("hidden");
    expect(eval2.visibility.autoApprove).toBe("visible");

    // Non-executing safety check on malicious string (#822, #841, #904: records error instead of silent 0)
    const safe = evaluateXfaRules({ values: {} }, [
      { targetField: "out", kind: "calculate", expression: "process.exit(1)" },
    ]);
    expect(safe.values.out).toBeUndefined();
    expect(safe.errors.out).toBeTruthy();
  });

  it("#4208 converts empty choices and lists without shifting declared option indexes", () => {
    const xml = `<template><subform>
      <field name="ordered">
        <ui><choiceList/></ui><value><text>Outside</text></value>
        <items><text/><text>A</text><text></text><text>B</text></items>
      </field>
      <field name="empty"><ui><choiceList/></ui><items/></field>
      <field name="missing"><ui><choiceList/></ui></field>
    </subform></template>`;
    const converted = convertXfaToAcroFormPdf(makeXfaSamplePdf(xml));
    const pdf = decodeRawLatin1(converted.bytes);
    expect(pdf).toContain("/Opt [() (A) () (B) (Outside)]");
    expect(pdf).toContain("/Opt []");
    expect(pdf).toContain("/Opt [(Option 1)]");
    expect(converted.summary.defaultedChoiceCount).toBe(1);
  });

  it("converts an XFA PDF to a standard static AcroForm PDF without /XFA", () => {
    const xfaPdf = makeXfaSamplePdf();
    const res = convertXfaToAcroFormPdf(xfaPdf, { total: "2500" });
    expect(res.convertedCount).toBe(3);
    const raw = decodeRawLatin1(res.bytes);
    expect(raw).not.toContain("/XFA");
    expect(raw).toContain("/AcroForm");
    expect(raw).toContain("/Subtype /Widget");
    expect(raw).toContain("2500");
  });
});

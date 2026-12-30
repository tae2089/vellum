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

  it("rejects missing aggregate arguments without overwriting calculated fields", () => {
    const result = evaluateXfaRules({ values: { out: 77, nestedOut: 88, amount: 4 } }, [
      { targetField: "out", kind: "calculate", expression: "Sum(1,)" },
      { targetField: "nestedOut", kind: "calculate", expression: "Sum(Max(amount, ), 2)" },
      { targetField: "leadingMissing", kind: "calculate", expression: "Sum(,)" },
      { targetField: "normal", kind: "calculate", expression: "Sum(1,2)" },
      { targetField: "nested", kind: "calculate", expression: "Sum(Max(amount, 3), 2)" },
    ]);
    expect(result.values).toMatchObject({ out: 77, nestedOut: 88, normal: 3, nested: 6 });
    expect(result.values.leadingMissing).toBeUndefined();
    expect(result.errors.out).toMatch(/Missing operand/);
    expect(result.errors.nestedOut).toMatch(/Missing operand/);
    expect(result.errors.leadingMissing).toMatch(/Missing operand/);
    expect(result.errors.normal).toBeUndefined();
    expect(result.errors.nested).toBeUndefined();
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

describe("XFA numeric field values (#4209)", () => {
  it.each([
    "1,5kg",
    "1,5",
    "1234,567",
    "1,234,56",
    "12.3.4",
    "12 kg",
    "0x10",
    "1e309",
    Number.POSITIVE_INFINITY,
  ])("rejects %j in numeric contexts without overwriting the target", (qty) => {
    const result = evaluateXfaRules({ values: { qty, out: 77, other: 3 } }, [
      { targetField: "out", kind: "calculate", expression: "qty * 2" },
      { targetField: "approved", kind: "visible", expression: "qty > 0" },
      { targetField: "independent", kind: "calculate", expression: "other * 2" },
    ]);
    expect(result.values).toEqual({ qty, out: 77, other: 3, independent: 6 });
    expect(result.visibility).toEqual({});
    expect(result.errors).toEqual({
      out: expect.stringMatching(/numeric value/i),
      approved: expect.stringMatching(/numeric value/i),
    });
  });

  it.each([
    [" +1,234,567.25 ", 2_469_134.5],
    ["-.5", -1],
    ["2.5e2", 500],
    ["12.", 24],
    [12.5, 25],
    ["", 0],
    [" \t\n ", 0],
  ])("coerces %j when it fully matches the supported format", (qty, expected) => {
    const result = evaluateXfaRules({ values: { qty } }, [
      { targetField: "out", kind: "calculate", expression: "qty * 2" },
    ]);
    expect(result.values.out).toBe(expected);
    expect(result.errors).toEqual({});
  });

  it("validates aggregate values while still counting nonnumeric cells", () => {
    const items = {
      name: "items",
      columns: ["amount", "quantity"],
      rows: [
        { amount: "1,250.50", quantity: "1,5kg" },
        { amount: ".5", quantity: "Text" },
        { quantity: "" },
      ],
    };
    const result = evaluateXfaRules({ values: { exact: 77, unqualified: 88 }, tables: { items } }, [
      { targetField: "exact", kind: "calculate", expression: "Sum(items.quantity)" },
      { targetField: "unqualified", kind: "calculate", expression: "Sum(quantity)" },
      { targetField: "count", kind: "calculate", expression: "Count(items.quantity)" },
      { targetField: "total", kind: "calculate", expression: "Sum(items.amount)" },
    ]);
    expect(result.values).toEqual({ exact: 77, unqualified: 88, count: 3, total: 1251 });
    expect(result.errors).toEqual({
      exact: expect.stringMatching(/numeric value/i),
      unqualified: expect.stringMatching(/numeric value/i),
    });
  });
});

describe("XFA aggregate references through parentheses (#4210)", () => {
  const t = { name: "t", columns: ["amount", "fee"], rows: [{ amount: 10, fee: 3 }] };

  it("rejects a scalar/column collision with and without wrapping parentheses", () => {
    const result = evaluateXfaRules(
      { values: { amount: 900, bare: 77, wrapped: 88, count: 99 }, tables: { t } },
      [
        { targetField: "bare", kind: "calculate", expression: "Sum(amount)" },
        { targetField: "wrapped", kind: "calculate", expression: "Sum(((amount)))" },
        { targetField: "count", kind: "calculate", expression: "Count((amount))" },
        { targetField: "qualified", kind: "calculate", expression: "Sum(t.amount)" },
        { targetField: "scalar", kind: "calculate", expression: "(amount) + 1" },
        { targetField: "scalarArg", kind: "calculate", expression: "Sum((amount + 1))" },
      ],
    );
    expect(result.values).toEqual({
      amount: 900,
      bare: 77,
      wrapped: 88,
      count: 99,
      qualified: 10,
      scalar: 901,
      scalarArg: 901,
    });
    expect(result.errors.bare).toMatch(/ambiguous.*amount.*t\.amount/i);
    expect(result.errors.wrapped).toBe(result.errors.bare);
    expect(result.errors.count).toBe(result.errors.bare);
  });

  it("preserves grouped references and computed scalar arguments when unambiguous", () => {
    const result = evaluateXfaRules({ values: { factor: 2, amount: 900 }, tables: { t } }, [
      { targetField: "qualified", kind: "calculate", expression: "Sum(((t.amount)), factor)" },
      { targetField: "column", kind: "calculate", expression: "Sum((fee))" },
      { targetField: "scalar", kind: "calculate", expression: "Sum(((factor)))" },
      { targetField: "expression", kind: "calculate", expression: "Sum((factor + 1), (fee))" },
    ]);
    expect(result.errors).toEqual({});
    expect(result.values).toMatchObject({ qualified: 12, column: 3, scalar: 2, expression: 6 });
  });

  it("also rejects grouped columns shared by multiple tables with no scalar", () => {
    const other = { name: "other", columns: ["fee"], rows: [{ fee: 4 }] };
    const result = evaluateXfaRules({ values: { out: 77 }, tables: { t, other } }, [
      { targetField: "out", kind: "calculate", expression: "Sum((fee))" },
      { targetField: "qualified", kind: "calculate", expression: "Sum((other.fee))" },
    ]);
    expect(result.values.out).toBe(77);
    expect(result.errors.out).toMatch(/Ambiguous XFA column reference "fee"/);
    expect(result.values.qualified).toBe(4);
  });
});

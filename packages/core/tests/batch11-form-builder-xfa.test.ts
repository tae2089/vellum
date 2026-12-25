import { describe, expect, it } from "vitest";
import {
  appendAcroFormFieldsToPdf,
  FormBuilderController,
  validateFormFieldDrafts,
} from "../src/form-builder.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { parseXfaXml } from "../src/xfa-parser.js";

function buildPdf(objs: string[]): Uint8Array {
  let out = "%PDF-1.7\n";
  const offs = [0];
  for (const o of objs) {
    offs.push(out.length);
    out += o;
  }
  const xref = out.length;
  out += `xref\n0 ${offs.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offs.length; i++) out += `${String(offs[i]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${offs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return encodeRawLatin1(out);
}

describe("Batch 11: Form Builder, Geometry, Toggle Defaults & XFA (#520, #537, #584–#588)", () => {
  it("#520 preserves repeating XFA row values and flags ambiguous leaf names", () => {
    const repeatingXml = `
      <template>
        <subform name="form1">
          <subform name="row">
            <field name="item"><ui><textEdit/></ui></field>
          </subform>
        </subform>
      </template>
      <xfa:datasets>
        <xfa:data>
          <form1>
            <row><item>AAA</item></row>
            <row><item>BBB</item></row>
          </form1>
        </xfa:data>
      </xfa:datasets>
    `;
    const res = parseXfaXml(repeatingXml);
    expect(res.fields.map((f) => f.value)).toEqual(["AAA", "BBB"]);

    const ambiguousXml = `
      <template>
        <subform name="other">
          <field name="amount"><ui><textEdit/></ui></field>
        </subform>
      </template>
      <xfa:datasets>
        <xfa:data>
          <secA><amount>100</amount></secA>
          <secB><amount>200</amount></secB>
        </xfa:data>
      </xfa:datasets>
    `;
    const amb = parseXfaXml(ambiguousXml);
    expect(amb.fields.find((f) => f.name === "amount")?.value).toBe("");
    expect(amb.warning).toMatch(/Ambiguous dataset values/);
  });

  it("#584 resolves indirect /Kids array in true page-tree order", () => {
    const pdf = buildPdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids 5 0 R /Count 2 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] >>\nendobj\n",
      "4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] >>\nendobj\n",
      "5 0 obj\n[4 0 R 3 0 R]\nendobj\n",
    ]);
    const out = appendAcroFormFieldsToPdf(
      pdf,
      [
        {
          id: "f1",
          pageIndex: 0,
          type: "text",
          name: "item",
          rect: { left: 0.1, top: 0.1, width: 0.3, height: 0.05 },
          defaultValue: "hello",
        },
      ],
      [
        { width: 600, height: 800 },
        { width: 600, height: 800 },
      ],
    );
    const text = decodeRawLatin1(out);
    // Page 0 is object 4 (NOT object 3!)
    expect(text).toContain("/P 4 0 R");
    expect(text).not.toContain("/P 3 0 R");
  });

  it("#585 does not mutate a shared indirect /Annots array when adding a field to page 0", () => {
    const pdf = buildPdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Annots 5 0 R >>\nendobj\n",
      "4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Annots 5 0 R >>\nendobj\n",
      "5 0 obj\n[]\nendobj\n",
    ]);
    const out = appendAcroFormFieldsToPdf(
      pdf,
      [
        {
          id: "f1",
          pageIndex: 0,
          type: "text",
          name: "onlyPage0",
          rect: { left: 0.2, top: 0.2, width: 0.2, height: 0.05 },
        },
      ],
      [
        { width: 600, height: 800 },
        { width: 600, height: 800 },
      ],
    );
    const text = decodeRawLatin1(out);
    // Page 3 gets its own inline /Annots [6 0 R]; shared object 5 MUST stay untouched (`[]`)
    expect(text).toMatch(
      /3 0 obj\s*<< \/Type \/Page \/Parent 2 0 R \/MediaBox \[0 0 600 800\] \/Annots \[6 0 R\] >>/,
    );
    expect(text).not.toMatch(/5 0 obj\s*\[\s*6 0 R/);
  });

  it("#586 inherits /CropBox from parent /Pages before falling back to child /MediaBox", () => {
    const pdf = buildPdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 /CropBox [100 100 500 700] >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] >>\nendobj\n",
    ]);
    const out = appendAcroFormFieldsToPdf(
      pdf,
      [
        {
          id: "f1",
          pageIndex: 0,
          type: "text",
          name: "cropped",
          rect: { left: 0.3, top: 0.25, width: 0.2, height: 0.1 },
        },
      ],
      [{ width: 400, height: 600 }],
    );
    expect(decodeRawLatin1(out)).toContain("/Rect [220 490 300 550]");
  });

  it("#537 accounts for direct and inherited /Rotate 90/180/270", () => {
    const pdf90 = buildPdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 /Rotate 90 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] >>\nendobj\n",
    ]);
    const out90 = appendAcroFormFieldsToPdf(
      pdf90,
      [
        {
          id: "f1",
          pageIndex: 0,
          type: "text",
          name: "rot90",
          rect: { left: 0.1, top: 0.1, width: 0.3, height: 0.05 },
        },
      ],
      [{ width: 800, height: 600 }],
    );
    // For rotate=90 on 600x800: p1=(0.1*600, 0.1*800)=(60,80), p2=(0.15*600, 0.4*800)=(90,320)
    expect(decodeRawLatin1(out90)).toContain("/Rect [60 80 90 320]");
  });

  it("#587 clamps edge rects strictly inside [0..1] and rejects out-of-range pageIndex", () => {
    const ctrl = new FormBuilderController();
    const added = ctrl.addField({
      id: "edge",
      pageIndex: 0,
      type: "text",
      name: "edgeField",
      rect: { left: 1, top: 1, width: 0.2, height: 0.1 },
    });
    expect(added.rect.left + added.rect.width).toBeCloseTo(1, 6);
    expect(added.rect.top + added.rect.height).toBeCloseTo(1, 6);

    const issues = validateFormFieldDrafts([{ ...added, pageIndex: 5 }], 2);
    expect(issues.some((i) => i.code === "invalid_page")).toBe(true);

    const pdf = buildPdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] >>\nendobj\n",
    ]);
    expect(() =>
      appendAcroFormFieldsToPdf(pdf, [{ ...added, pageIndex: 5 }], [{ width: 600, height: 800 }]),
    ).toThrow(/Invalid page index 5/);
  });

  it("#588 initializes checkbox/radio defaultValue=Yes with /V /Yes, /AS /Yes, /AP and rejects invalid defaults", () => {
    const pdf = buildPdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] >>\nendobj\n",
    ]);
    const out = appendAcroFormFieldsToPdf(
      pdf,
      [
        {
          id: "cb1",
          pageIndex: 0,
          type: "checkbox",
          name: "agree",
          rect: { left: 0.1, top: 0.1, width: 0.04, height: 0.03 },
          defaultValue: "Yes",
        },
        {
          id: "rb1",
          pageIndex: 0,
          type: "radio",
          name: "opt",
          rect: { left: 0.2, top: 0.1, width: 0.04, height: 0.03 },
          defaultValue: "Off",
        },
      ],
      [{ width: 600, height: 800 }],
    );
    const text = decodeRawLatin1(out);
    expect(text).toContain("/V /Yes /AS /Yes /AP << /N << /Yes ");
    expect(text).toContain("/V /Off /AS /Off /AP << /N << /Yes ");

    expect(() =>
      appendAcroFormFieldsToPdf(
        pdf,
        [
          {
            id: "bad",
            pageIndex: 0,
            type: "checkbox",
            name: "badToggle",
            rect: { left: 0.1, top: 0.1, width: 0.04, height: 0.03 },
            defaultValue: "MAYBE",
          },
        ],
        [{ width: 600, height: 800 }],
      ),
    ).toThrow(/Unsupported default value/);
  });
});

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { appendAcroFormFieldsToPdf } from "../src/form-builder.js";
import { parseIndirectObjects } from "../src/pdf-object-parser.js";
import { resolveStrokeWidthPt } from "../src/worker/pdfium-annot-appearance.js";
import { createAnnotationPageObjects } from "../src/worker/pdfium-annot-objects.js";
import { parseXfaXml } from "../src/xfa-parser.js";

describe("Batch 5a: AcroForm writer, annotation flattening, strokeWidth & XFA", () => {
  it("#387 appends AcroForm widget incrementally while preserving pages, contents, resources, and outlines", () => {
    const pdfPath = path.resolve(process.cwd(), "tests/fixtures/korean-sample.pdf");
    const original = new Uint8Array(fs.readFileSync(pdfPath));
    const origObjs = parseIndirectObjects(original);
    const origRoot = origObjs.find((o) =>
      /\/Type\s*\/Catalog\b/.test(new TextDecoder("latin1").decode(o.bodyBytes)),
    );
    const origRootBody = origRoot ? new TextDecoder("latin1").decode(origRoot.bodyBytes) : "";
    expect(origRootBody).toMatch(/\/Pages\s+\d+\s+\d+\s+R/);

    const updated = appendAcroFormFieldsToPdf(
      original,
      [
        {
          id: "f1",
          pageIndex: 1,
          type: "text",
          name: "memo_field",
          rect: { left: 0.1, top: 0.2, width: 0.3, height: 0.05 },
          defaultValue: "Hello",
        },
      ],
      [
        { width: 595, height: 842 },
        { width: 595, height: 842 },
      ],
    );

    const updatedMap = new Map<number, string>();
    for (const o of parseIndirectObjects(updated)) {
      updatedMap.set(o.objectNumber, new TextDecoder("latin1").decode(o.bodyBytes));
    }

    const newRoot = origRoot ? updatedMap.get(origRoot.objectNumber) : "";
    expect(newRoot).toMatch(/\/Pages\s+\d+\s+\d+\s+R/);
    expect(newRoot).toContain("/AcroForm");
    expect(newRoot).toContain("/NeedAppearances true");

    // Verify target page kept /Contents, /MediaBox, /Resources, and /Parent
    const widgetObj = [...updatedMap.values()].find(
      (b) => b.includes("/Subtype /Widget") && b.includes("/T (memo_field)"),
    );
    expect(widgetObj).toBeTruthy();
    const pageRef = /\/P\s+(\d+)\s+\d+\s+R/.exec(widgetObj ?? "")?.[1];
    expect(pageRef).toBeTruthy();
    const updatedPage = updatedMap.get(Number.parseInt(pageRef ?? "0", 10)) ?? "";
    expect(updatedPage).toContain("/Parent");
    expect(updatedPage).toContain("/MediaBox");
    expect(updatedPage).toContain("/Contents");
    expect(updatedPage).toContain("/Resources");
    expect(updatedPage).toContain("/Annots");
  });

  it("#387 preserves existing /AcroForm /Fields and /Annots when adding a second field", () => {
    const objs = [
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] >> >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Annots [4 0 R] /Contents 5 0 R /Resources << >> >>\nendobj\n",
      "4 0 obj\n<< /Type /Annot /Subtype /Widget /FT /Tx /T (existing) /Rect [10 10 100 30] /P 3 0 R >>\nendobj\n",
      "5 0 obj\n<< /Length 0 >>\nstream\n\nendstream\nendobj\n",
    ];
    let raw = "%PDF-1.4\n";
    const offs = [0];
    for (const o of objs) {
      offs.push(raw.length);
      raw += o;
    }
    const xref = raw.length;
    raw += `xref\n0 ${offs.length}\n0000000000 65535 f \n`;
    for (let i = 1; i < offs.length; i++) raw += `${String(offs[i]).padStart(10, "0")} 00000 n \n`;
    raw += `trailer\n<< /Size ${offs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;

    const out = appendAcroFormFieldsToPdf(
      new TextEncoder().encode(raw),
      [
        {
          id: "f2",
          pageIndex: 0,
          type: "text",
          name: "added",
          rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.05 },
        },
      ],
      [{ width: 600, height: 800 }],
    );
    const map = new Map<number, string>();
    for (const o of parseIndirectObjects(out)) {
      map.set(o.objectNumber, new TextDecoder("latin1").decode(o.bodyBytes));
    }
    expect(map.get(1)).toContain("4 0 R");
    expect(map.get(1)).toContain("6 0 R");
    expect(map.get(3)).toContain("4 0 R");
    expect(map.get(3)).toContain("6 0 R");
  });

  it("#394 throws instead of silently stripping Korean/CJK text when flattening without Unicode rasterizer", () => {
    // biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
    const fakePdfium = {
      _FPDFPageObj_CreateNewRect: () => 1,
      _FPDFPageObj_SetFillColor: () => {},
      _FPDFPath_SetDrawMode: () => {},
      _FPDFPageObj_CreateNewPath: () => 2,
      _FPDFPath_LineTo: () => {},
      _FPDFPath_Close: () => {},
      _FPDFPageObj_SetStrokeColor: () => {},
      _FPDFPageObj_SetStrokeWidth: () => {},
    };
    // biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols
    const annot = {
      id: "a-ko",
      pageIndex: 0,
      rect: { x: 0.1, y: 0.1, width: 0.3, height: 0.1 },
      color: { r: 15, g: 23, b: 42, a: 255 },
      author: "tester",
      createdAt: null,
      kind: { type: "freeText" as const, text: "승인 OK 2026", fontSize: 12 },
    };
    expect(() =>
      createAnnotationPageObjects(
        fakePdfium as never,
        1,
        1,
        { pageIndex: 0, width: 600, height: 800, rotation: 0 },
        annot,
      ),
    ).toThrow(/Cannot flatten non-ASCII annotation text/);
  });

  it("#424 scales normalized strokeWidth ratios against pageWidth in PDF points", () => {
    expect(resolveStrokeWidthPt(0.004, 600)).toBeCloseTo(2.4, 3);
    expect(resolveStrokeWidthPt(0.02, 600)).toBeCloseTo(12, 3);
    expect(resolveStrokeWidthPt(3, 600)).toBe(3);
    expect(resolveStrokeWidthPt(0, 600)).toBe(0.5);
  });

  it("#436 separates XFA caption label from inline value and preserves dataset priority", () => {
    const withCaption =
      '<template><field name="name"><caption><value><text>이름</text></value></caption><ui><textEdit/></ui><value><text>Kim</text></value></field></template>';
    const r1 = parseXfaXml(withCaption);
    expect(r1.fields[0]?.caption).toBe("이름");
    expect(r1.fields[0]?.value).toBe("Kim");

    const captionOnly =
      '<template><field name="name"><caption><value><text>이름</text></value></caption><ui><textEdit/></ui></field></template>';
    const r2 = parseXfaXml(captionOnly);
    expect(r2.fields[0]?.caption).toBe("이름");
    expect(r2.fields[0]?.value).toBe("");

    const withDataset = `<xfa:datasets><xfa:data><name>Park</name></xfa:data></xfa:datasets>${withCaption}`;
    const r3 = parseXfaXml(withDataset);
    expect(r3.fields[0]?.caption).toBe("이름");
    expect(r3.fields[0]?.value).toBe("Park");
  });
});

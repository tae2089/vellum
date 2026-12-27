import { describe, expect, it } from "vitest";
import { VellumError } from "../src/errors.js";
import { computeRadioGroupFlags } from "../src/form-pdf-radio.js";
import { appendAcroFormFieldsToPdf } from "../src/form-pdf-writer.js";
import { attachmentArrayItems } from "../src/pdf-attachment-paths.js";
import { attachmentFields, attachmentValue } from "../src/pdf-attachment-values.js";
import { decodePdfStringBytes } from "../src/pdf-dict-strip.js";
import { parseIndirectObjects } from "../src/pdf-object-parser.js";
import { encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { signPdfBytes } from "../src/pdf-signing.js";
import { MAX_FORM_PRUNE_DEPTH, pruneOrphanAcroFormFields } from "../src/worker/pdf-form-prune.js";
import {
  disambiguateFieldTitles,
  ensureAcroFormInPdf,
  readFieldTitle,
} from "../src/worker/pdf-merge-meta.js";

function buildPdf(bodies: readonly string[]): Uint8Array {
  let out = "%PDF-1.7\n";
  const offsets = [0];
  bodies.forEach((body, idx) => {
    offsets.push(out.length);
    out += `${idx + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) {
    out += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return encodeRawLatin1(out);
}

function parseDict(bytes: Uint8Array) {
  const objects = new Map(parseIndirectObjects(bytes).map((o) => [o.objectNumber, o]));
  const dict = (ref?: string) => attachmentFields(attachmentValue(ref, objects));
  const items = (val?: string) => [...attachmentArrayItems(attachmentValue(val, objects))];
  return { objects, dict, items };
}

const dummySigner = () => new Uint8Array([0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x02]);

describe("Phase 91-2: form writer, signing, radio groups, pruning & merge dedup", () => {
  describe("#1326 indirect /Fields array & duplicate name prevention", () => {
    it("appends form fields and signature directly into indirect /Fields object without duplicates", async () => {
      const base = buildPdf([
        "<< /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [6 0 R] >>",
        "<< /Fields 5 0 R >>",
        "[6 0 R]",
        "<< /Type /Annot /Subtype /Widget /FT /Tx /T (Applicant) /V (Alice) /Rect [10 10 120 30] /P 3 0 R >>",
      ]);

      const withForm = appendAcroFormFieldsToPdf(
        base,
        [
          {
            id: "f1",
            pageIndex: 0,
            type: "text",
            name: "Applicant",
            rect: { left: 0.1, top: 0.2, width: 0.3, height: 0.05 },
            defaultValue: "Bob",
          },
        ],
        [{ width: 612, height: 792 }],
      );

      const signed = await signPdfBytes(withForm, {
        fieldName: "Applicant",
        signerName: "Tester",
        reason: "Approve",
        placeholderBytes: 128,
        externalSigner: dummySigner,
      });

      const { dict, items } = parseDict(signed.bytes);
      const acro = dict(dict("1 0 R").get("AcroForm"));
      expect(acro.get("Fields")).toBe("5 0 R");
      const fieldRefs = items("5 0 R");
      expect(fieldRefs).toHaveLength(3);
      expect(fieldRefs[0]).toBe("6 0 R");
      expect(fieldRefs[2]).toBe(`${signed.widgetObjectNumber} 0 R`);

      const names = fieldRefs.map((ref) => decodePdfStringBytes(dict(ref).get("T") ?? ""));
      expect(names).toEqual(["Applicant", "Applicant_2", "Applicant_3"]);
      expect(new Set(names).size).toBe(3);
      expect(signed.fieldName).toBe("Applicant_3");
      const [b0, b1, b2, b3] = signed.byteRange;
      expect(b0).toBe(0);
      expect(b2 + b3).toBe(signed.bytes.byteLength);
      expect(signed.bytes[b1]).toBe(0x3c);
      expect(signed.bytes[b2 - 1]).toBe(0x3e);
      expect(dict("6 0 R").get("V")).toBe("(Alice)");
    });

    it("throws VellumError without mutating input when indirect /Fields cannot be resolved", async () => {
      const missingFieldsPdf = buildPdf([
        "<< /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
        "<< /Fields 99 0 R >>",
      ]);
      const badTypeFieldsPdf = buildPdf([
        "<< /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
        "<< /Fields 5 0 R >>",
        "<< /NotAnArray true >>",
      ]);
      const wrongGenFieldsPdf = buildPdf([
        "<< /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
        "<< /Fields 5 1 R >>",
        "[]",
      ]);

      for (const pdf of [missingFieldsPdf, badTypeFieldsPdf, wrongGenFieldsPdf]) {
        const snapshot = pdf.slice();
        expect(() =>
          appendAcroFormFieldsToPdf(
            pdf,
            [
              {
                id: "t1",
                pageIndex: 0,
                type: "text",
                name: "x",
                rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.05 },
              },
            ],
            [{ width: 612, height: 792 }],
          ),
        ).toThrowError(VellumError);
        await expect(signPdfBytes(pdf, { externalSigner: dummySigner })).rejects.toThrowError(
          VellumError,
        );
        expect(pdf).toEqual(snapshot);
      }
    });
  });

  describe("#1426 direct inline /Annots with nested arrays", () => {
    it("appends form widget and signature ref at end of inline /Annots without corrupting /Rect", async () => {
      const base = buildPdf([
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [<< /Type /Annot /Subtype /Text /Rect [1 2 3 4] /Contents (note [nested]) >>] >>",
      ]);

      const withField = appendAcroFormFieldsToPdf(
        base,
        [
          {
            id: "f1",
            pageIndex: 0,
            type: "text",
            name: "Memo",
            rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.05 },
          },
        ],
        [{ width: 612, height: 792 }],
      );

      const signed = await signPdfBytes(withField, {
        signerName: "Reviewer",
        reason: "Verified",
        placeholderBytes: 128,
        externalSigner: dummySigner,
      });

      const { dict, items } = parseDict(signed.bytes);
      const annots = items(dict("3 0 R").get("Annots"));
      expect(annots).toHaveLength(3);
      const firstAnnot = attachmentFields(annots[0] ?? "");
      expect(firstAnnot.get("Subtype")).toBe("/Text");
      expect(firstAnnot.get("Rect")).toBe("[1 2 3 4]");
      expect(firstAnnot.get("Contents")).toBe("(note [nested])");
      expect(dict(annots[1]).get("T")).toBe("(Memo)");
      expect(dict(annots[2]).get("FT")).toBe("/Sig");
      expect(dict(annots[2]).get("T")).toBe("(Signature1)");
      expect(signed.fieldName).toBe("Signature1");
    });
  });

  describe("#1628 & #1629 radio group flags and multiple default Yes normalization", () => {
    it("preserves Required and ReadOnly bits and applies consistent OR-merge for mismatched members", () => {
      const base = buildPdf([
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
      ]);
      const uniform = appendAcroFormFieldsToPdf(
        base,
        [
          {
            id: "r1",
            pageIndex: 0,
            type: "radio",
            name: "choice",
            required: true,
            readOnly: true,
            defaultValue: "Yes",
            rect: { left: 0.1, top: 0.1, width: 0.04, height: 0.04 },
          },
          {
            id: "r2",
            pageIndex: 0,
            type: "radio",
            name: "choice",
            required: true,
            readOnly: true,
            rect: { left: 0.2, top: 0.1, width: 0.04, height: 0.04 },
          },
        ],
        [{ width: 612, height: 792 }],
      );
      const { dict, items } = parseDict(uniform);
      const fields = items(dict(dict("1 0 R").get("AcroForm")).get("Fields"));
      expect(fields).toHaveLength(1);
      expect(dict(fields[0]).get("Ff")).toBe("49155");

      expect(
        computeRadioGroupFlags([
          {
            id: "a",
            pageIndex: 0,
            type: "radio",
            name: "g",
            rect: { left: 0, top: 0, width: 0.1, height: 0.1 },
            required: true,
          },
          {
            id: "b",
            pageIndex: 0,
            type: "radio",
            name: "g",
            rect: { left: 0.2, top: 0, width: 0.1, height: 0.1 },
            readOnly: true,
          },
        ]),
      ).toBe(49155);
      expect(
        computeRadioGroupFlags([
          {
            id: "a",
            pageIndex: 0,
            type: "radio",
            name: "g",
            rect: { left: 0, top: 0, width: 0.1, height: 0.1 },
            readOnly: true,
          },
          {
            id: "b",
            pageIndex: 0,
            type: "radio",
            name: "g",
            rect: { left: 0.2, top: 0, width: 0.1, height: 0.1 },
          },
        ]),
      ).toBe(49153);
    });

    it("normalizes multiple default Yes radio members so parent /V matches exactly one child /AS", () => {
      const base = buildPdf([
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
      ]);
      const out = appendAcroFormFieldsToPdf(
        base,
        [
          {
            id: "r1",
            pageIndex: 0,
            type: "radio",
            name: "decision",
            defaultValue: "Yes",
            rect: { left: 0.1, top: 0.1, width: 0.04, height: 0.04 },
          },
          {
            id: "r2",
            pageIndex: 0,
            type: "radio",
            name: "decision",
            defaultValue: "Yes",
            rect: { left: 0.2, top: 0.1, width: 0.04, height: 0.04 },
          },
          {
            id: "r3",
            pageIndex: 0,
            type: "radio",
            name: "decision",
            defaultValue: "Yes",
            rect: { left: 0.3, top: 0.1, width: 0.04, height: 0.04 },
          },
        ],
        [{ width: 612, height: 792 }],
      );
      const { dict, items } = parseDict(out);
      const parentRef = items(dict(dict("1 0 R").get("AcroForm")).get("Fields"))[0];
      const parent = dict(parentRef);
      const kids = items(parent.get("Kids"));
      expect(parent.get("V")).toBe("/Option1");
      expect(kids.map((k) => dict(k).get("AS"))).toEqual(["/Option1", "/Off", "/Off"]);
    });
  });

  describe("#1343 bounded page-delete form field pruning", () => {
    it("throws VellumError without mutating input on cycle, excessive depth, or excessive iterations", () => {
      const cyclic = buildPdf([
        "<< /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
        "<< /Fields [5 0 R] >>",
        "<< /FT /Tx /T (loopA) /Kids [6 0 R] >>",
        "<< /FT /Tx /T (loopB) /Kids [5 0 R] >>",
      ]);
      const cyclicCopy = cyclic.slice();
      expect(() => pruneOrphanAcroFormFields(cyclic)).toThrowError(
        expect.objectContaining({ name: "VellumError", code: "PDF_STRUCTURE_LIMIT_EXCEEDED" }),
      );
      expect(cyclic).toEqual(cyclicCopy);

      const depthCount = MAX_FORM_PRUNE_DEPTH + 3;
      const deepBodies = [
        "<< /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
        "<< /Fields [5 0 R] >>",
      ];
      for (let i = 0; i < depthCount; i += 1) {
        const objNum = 5 + i;
        deepBodies.push(
          i < depthCount - 1
            ? `<< /FT /Tx /T (d${i}) /Kids [${objNum + 1} 0 R] >>`
            : `<< /Type /Annot /Subtype /Widget /T (leaf) /P 3 0 R >>`,
        );
      }
      const deepPdf = buildPdf(deepBodies);
      const deepCopy = deepPdf.slice();
      expect(() => pruneOrphanAcroFormFields(deepPdf)).toThrowError(
        expect.objectContaining({ name: "VellumError", code: "PDF_STRUCTURE_LIMIT_EXCEEDED" }),
      );
      expect(deepPdf).toEqual(deepCopy);

      const widePdf = buildPdf([
        "<< /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
        "<< /Fields [5 0 R 6 0 R 7 0 R 8 0 R] >>",
        "<< /Type /Annot /Subtype /Widget /T (f1) /P 3 0 R >>",
        "<< /Type /Annot /Subtype /Widget /T (f2) /P 3 0 R >>",
        "<< /Type /Annot /Subtype /Widget /T (f3) /P 3 0 R >>",
        "<< /Type /Annot /Subtype /Widget /T (f4) /P 3 0 R >>",
      ]);
      const wideCopy = widePdf.slice();
      expect(() => pruneOrphanAcroFormFields(widePdf, { maxIterations: 3 })).toThrowError(
        expect.objectContaining({ name: "VellumError", code: "PDF_STRUCTURE_LIMIT_EXCEEDED" }),
      );
      expect(widePdf).toEqual(wideCopy);
    });

    it("preserves valid multi-page fields and caches shared DAG field nodes", () => {
      const multiPage = buildPdf([
        "<< /Type /Catalog /Pages 2 0 R /AcroForm 5 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [7 0 R] >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [8 0 R] >>",
        "<< /Fields [6 0 R 9 0 R] >>",
        "<< /FT /Tx /T (shared) /V (KEEP) /Kids [7 0 R 8 0 R] >>",
        "<< /Type /Annot /Subtype /Widget /Parent 6 0 R /P 3 0 R >>",
        "<< /Type /Annot /Subtype /Widget /Parent 6 0 R /P 4 0 R >>",
        "<< /FT /Tx /T (dupRef) /Kids [7 0 R 7 0 R] >>",
      ]);
      const pruned = pruneOrphanAcroFormFields(multiPage);
      const { dict, items } = parseDict(pruned);
      expect(dict("6 0 R").get("V")).toBe("(KEEP)");
      expect(items(dict("6 0 R").get("Kids"))).toEqual(["7 0 R"]);
      expect(dict("8 0 R").size).toBe(0);
      expect(items(dict("9 0 R").get("Kids"))).toEqual(["7 0 R", "7 0 R"]);
    });
  });

  describe("#1537 linear-time field deduplication on merge/extract", () => {
    it("caches suffix cursor per base name so 2x fields ≈ 2x checks with zero collisions", () => {
      const measure = (count: number) => {
        const byNum = new Map<number, string>();
        const roots: number[] = [];
        for (let i = 1; i <= count; i += 1) {
          byNum.set(i, `<< /Type /Annot /Subtype /Widget /FT /Tx /T (dup) /V (${i}) >>`);
          roots.push(i);
        }
        let checks = 0;
        disambiguateFieldTitles(byNum, roots, () => {
          checks += 1;
        });
        const titles = roots.map((n) => readFieldTitle(byNum.get(n) ?? ""));
        expect(new Set(titles).size).toBe(count);
        return checks;
      };

      const checks200 = measure(200);
      const checks400 = measure(400);
      expect(checks200).toBe(199);
      expect(checks400).toBe(399);
      expect(checks400 / checks200).toBeCloseTo(2.0, 1);

      // Interleaved existing suffixed names never collide.
      const interleaved = new Map<number, string>([
        [1, "<< /T (field) /V (1) >>"],
        [2, "<< /T (field) /V (2) >>"],
        [3, "<< /T (field_2) /V (3) >>"],
        [4, "<< /T (field) /V (4) >>"],
        [5, "<< /T (field_4) /V (5) >>"],
        [6, "<< /T (field) /V (6) >>"],
      ]);
      disambiguateFieldTitles(interleaved, [1, 2, 3, 4, 5, 6]);
      expect([1, 2, 3, 4, 5, 6].map((n) => readFieldTitle(interleaved.get(n) ?? ""))).toEqual([
        "field",
        "field_3",
        "field_2",
        "field_5",
        "field_4",
        "field_6",
      ]);

      // Normal distinct document preserves names and values unchanged.
      const normal = buildPdf([
        "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R 5 0 R] >> >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [4 0 R 5 0 R] >>",
        "<< /Type /Annot /Subtype /Widget /FT /Tx /T (first) /V (One) /P 3 0 R >>",
        "<< /Type /Annot /Subtype /Widget /FT /Tx /T (second) /V (Two) /P 3 0 R >>",
      ]);
      const ensured = ensureAcroFormInPdf(normal);
      const { dict } = parseDict(ensured);
      expect(dict("4 0 R").get("T")).toBe("(first)");
      expect(dict("4 0 R").get("V")).toBe("(One)");
      expect(dict("5 0 R").get("T")).toBe("(second)");
      expect(dict("5 0 R").get("V")).toBe("(Two)");
    });
  });
});

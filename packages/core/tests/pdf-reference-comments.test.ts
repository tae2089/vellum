import { describe, expect, it } from "vitest";
import { parseIndirectObjects } from "../src/pdf-object-parser.js";
import { stripPdfComments } from "../src/pdf-page-tree-parse.js";
import { decodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { ensureAcroFormInPdf } from "../src/worker/pdf-merge-meta.js";
import {
  extractAllXfaXmlFromPdf,
  extractXfaXmlFromPdf,
  saveXfaValuesToPdf,
} from "../src/xfa-writer.js";

/** One page, an indirect AcroForm (4), and two ASCII packet or widget objects (5, 6). */
function formPdf(form: string, objects: [string, string], pageFields = "") {
  const bodies = [
    "<< /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> ${pageFields} >>`,
    `<< ${form} >>`,
    ...objects,
  ];
  let pdf = "%PDF-1.7\n";
  const xref = ["0000000000 65535 f \n"];
  for (const [index, body] of bodies.entries()) {
    xref.push(`${String(pdf.length).padStart(10, "0")} 00000 n \n`);
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  }
  const offset = pdf.length;
  pdf += `xref\n0 ${xref.length}\n${xref.join("")}`;
  pdf += `trailer\n<< /Size ${xref.length} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

function packet(xml: string) {
  return `<< /Length ${xml.length} >>\nstream\n${xml}\nendstream`;
}

describe("PDF references separated by comments (#1658)", () => {
  it("reads and saves the datasets packet without overwriting the earlier XFA template", () => {
    const template =
      '<template xmlns="http://www.xfa.org/schema/xfa-template/3.3/"><subform/></template>';
    const datasets =
      '<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><xfa:data><count>1</count></xfa:data></xfa:datasets>';
    const pdf = formPdf(
      "/Fields [] /XFA [(template) 5 % [template packet]\n0 R\0(datasets)\0% data packet\n6 0 R]",
      [packet(template), packet(datasets)],
    );
    expect(extractXfaXmlFromPdf(pdf)).toBe(datasets);
    expect(extractAllXfaXmlFromPdf(pdf)).toBe(`${template}\n${datasets}`);

    const saved = saveXfaValuesToPdf(pdf, { count: "2" });
    const updated = datasets.replace("<count>1</count>", "<count>2</count>");
    expect(saved.updatedObjectNumber).toBe(6);
    expect(extractXfaXmlFromPdf(saved.bytes)).toBe(updated);
    expect(extractAllXfaXmlFromPdf(saved.bytes)).toBe(`${template}\n${updated}`);
  });

  it("appends the missing widget and the closing bracket outside the trailing Fields comment", () => {
    const pdf = formPdf(
      "/Fields [5 0 R % [next widget] 6 0 R\n]",
      [
        "<< /Type /Annot /Subtype /Widget /FT /Tx /T (First) /Rect [10 10 80 30] /P 3 0 R >>",
        "<< /Type /Annot /Subtype /Widget /FT /Tx /T (Second) /Rect [10 40 80 60] /P 3 0 R >>",
      ],
      "/Annots [5 0 R 6 0 R]",
    );
    const merged = ensureAcroFormInPdf(pdf);
    const form = parseIndirectObjects(merged).find((obj) => obj.objectNumber === 4);
    if (!form) throw new Error("Missing AcroForm after merging widget references");
    // Check the actual array after comments are removed, including its closing delimiter.
    const visible = stripPdfComments(decodeRawLatin1(form.bodyBytes));
    expect(visible).toMatch(/\/Fields\s*\[\s*5\s+0\s+R\s+6\s+0\s+R\s*\]\s*>>/);
  });
});

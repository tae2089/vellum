import path from "node:path";
import { expect, test } from "@playwright/test";

const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;
const heading = "Project record 1321";
const xfa = [
  '<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">',
  '<template xmlns="http://www.xfa.org/schema/xfa-template/3.3/"><subform name="project">',
  '<field name="code" x="64pt" y="320pt" w="180pt" h="24pt"><ui><textEdit/></ui></field>',
  "</subform></template>",
  '<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">',
  "<xfa:data><project><code>Alpha</code></project></xfa:data></xfa:datasets>",
  "</xdp:xdp>",
].join("");

function stream(text: string) {
  return `<< /Length ${text.length} >>\nstream\n${text}\nendstream`;
}

function sparsePdf(withForm: boolean) {
  const form = withForm ? " /AcroForm << /Fields [] /XFA 4097 0 R >>" : "";
  const content = [
    "q 0.10 0.40 0.85 rg 60 560 200 70 re f Q",
    `BT /F1 18 Tf 60 700 Td (${heading}) Tj ET`,
  ].join("\n");
  let pdf = "%PDF-1.7\n";
  let table = "xref\n0 6\n0000000000 65535 f \n";
  function add(id: number, body: string) {
    table += `${String(pdf.length).padStart(10, "0")} 00000 n \n`;
    pdf += `${id} 0 obj\n${body}\nendobj\n`;
  }
  add(1, `<< /Type /Catalog /Pages 2 0 R${form} >>`);
  add(2, "<< /Type /Pages /Count 1 /Kids [3 0 R] >>");
  add(
    3,
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 2048 0 R >> >> /Contents 4096 0 R >>",
  );
  add(4, "<< /Title (Project summary) >>");
  add(5, "<< /Title (Previous draft) >>"); // Unreferenced, removed by the optimizer.
  table += "2048 1\n";
  add(2048, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  table += `4096 ${withForm ? 2 : 1}\n`;
  add(4096, stream(content));
  if (withForm) add(4097, stream(xfa));
  const size = withForm ? 4098 : 4097;
  return `${pdf}${table}trailer\n<< /Size ${size} /Root 1 0 R /Info 4 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`;
}

const operations = ["optimize", "metadata", "PDF/A-2b", "grayscale", "XFA"] as const;

for (const operation of operations) {
  test(`${operation} writes a compact PDF with sparse object numbers (#1321)`, async ({ page }) => {
    await page.goto("/");
    const result = await page.evaluate(
      async ({ apiUrl, source, operation }) => {
        const {
          optimizePdfBytes,
          sanitizePdfDocument,
          convertToPdfA2b,
          convertPdfColorSpace,
          convertXfaToAcroFormPdf,
          PdfWorkerClient,
        }: typeof import("../../packages/core/src/index.js") = await import(apiUrl);
        const original = new TextEncoder().encode(source);
        function convert() {
          switch (operation) {
            case "optimize": {
              const result = optimizePdfBytes(original, { removeUnusedObjects: true });
              return { bytes: result.bytes, removed: result.removedObjectCount };
            }
            case "metadata": {
              const result = sanitizePdfDocument(original, { categories: ["metadata"] });
              return { bytes: result.bytes, categories: result.removedCategories };
            }
            case "PDF/A-2b": {
              const { bytes, report } = convertToPdfA2b(original);
              return { bytes, part: report.pdfaPart, conformance: report.pdfaConformance };
            }
            case "grayscale": {
              const result = convertPdfColorSpace(original, "grayscale");
              return { bytes: result.bytes, converted: result.convertedOperatorCount };
            }
            case "XFA": {
              const result = convertXfaToAcroFormPdf(original);
              return { bytes: result.bytes, fields: result.convertedCount };
            }
          }
        }
        const { bytes, ...effect } = convert();
        const size = bytes.byteLength;
        const pdf = new TextDecoder("latin1").decode(bytes);
        const xrefEntries = pdf.match(/^\d{10} \d{5} [nf]\b/gm)?.length ?? 0;
        const client = new PdfWorkerClient();
        try {
          await client.init(new URL("/vellum-assets/wasm", location.href).href);
          const { pageCount } = await client.open(bytes, "project.pdf");
          const { fullText } = await client.getPageText(0);
          const rgba = await client.render(0, 612, 792, 0);
          const offset = ((792 - 600) * 612 + 110) * 4;
          const color = Array.from(rgba.subarray(offset, offset + 3));
          const fields = (await client.getFormFields(0)).map(({ name, value }) => ({
            name,
            value,
          }));
          return { size, xrefEntries, effect, pageCount, fullText, color, fields };
        } finally {
          client.dispose();
        }
      },
      { apiUrl, source: sparsePdf(operation === "XFA"), operation },
    );

    // An expanded classic table would need over 80 KiB for the rows alone.
    expect(result.size).toBeLessThan(16 * 1024);
    expect(result.xrefEntries).toBeGreaterThan(0);
    expect(result.xrefEntries).toBeLessThan(32);
    expect(result.pageCount).toBe(1);
    expect(result.fullText.trim()).toBe(heading);
    if (operation === "optimize") expect(result.effect).toEqual({ removed: 1 });
    if (operation === "metadata") expect(result.effect).toEqual({ categories: ["metadata"] });
    if (operation === "PDF/A-2b") expect(result.effect).toEqual({ part: "2", conformance: "B" });
    if (operation === "XFA") {
      expect(result.effect).toEqual({ fields: 1 });
      expect(result.fields).toEqual([{ name: "code", value: "Alpha" }]);
    }
    const [red, green, blue] = result.color;
    if (operation === "grayscale") {
      expect(result.effect).toEqual({ converted: 1 });
      expect(red).toBeGreaterThan(0);
      expect(red).toBeLessThan(255);
      expect(result.color).toEqual([red, red, red]);
    } else {
      expect(blue).toBeGreaterThan(green);
      expect(green).toBeGreaterThan(red);
    }
  });
}

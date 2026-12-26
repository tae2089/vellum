import path from "node:path";
import { expect, type Page, test } from "@playwright/test";

const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;

function textStream(text: string, y: number) {
  const body = `BT /F1 18 Tf 48 ${y} Td (${text}) Tj ET`;
  return `<< /Length ${body.length} >>\nstream\n${body}\nendstream`;
}

// The page tree orders page 4 before page 3. Each has its own copy of the
// heading stream (7 and 6) and a different body stream (11 and 10).
function twoPagePdf() {
  const page = "/Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources 8 0 R";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R /AcroForm 13 0 R >>",
    "<< /Type /Pages /Kids [4\t0 R 3 0\nR] /Count 2 >>",
    `<< ${page} /Contents [6 0 R 10 0 R] /Annots 12 0 R >>`,
    `<< ${page} /Contents [7\t0\r\nR 11 0 R] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    textStream("Shared heading", 720),
    textStream("Shared heading", 720),
    "<< /Font 9 0 R >>",
    "<< /F1 5 0 R >>",
    textStream("Second page", 650),
    textStream("First page", 650),
    "[14 0\tR]",
    "<< /Fields [14 0 R] /DR 8 0 R /DA (/F1 12 Tf 0 g) /NeedAppearances true >>",
    "<< /Type /Annot /Subtype /Widget /FT /Tx /P 3 0 R /Rect [48 480 240 506] /T (Project) /V (Alpha) /F 4 >>",
  ];
  let pdf = "%PDF-1.7\n";
  const offsets = objects.map((body, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  const size = objects.length + 1;
  pdf += `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  return `${pdf}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
}

type Operation = "optimize" | "form" | "ocr";

async function roundTrip(page: Page, operation: Operation) {
  await page.goto("/");
  return page.evaluate(
    async ({ url, source, operation }) => {
      const {
        PdfWorkerClient,
        optimizePdfBytes,
        appendAcroFormFieldsToPdf,
        exportSearchablePdf,
      }: typeof import("../../packages/core/src/index.js") = await import(url);
      const original = new TextEncoder().encode(source);
      const size = { width: 612, height: 792 };
      const rect = { left: 0.1, top: 0.5, width: 0.4, height: 0.04 };
      let bytes: Uint8Array = original;
      let optimization: { removed: number; deduplicated?: number; contents: string[] } | undefined;
      if (operation === "optimize") {
        const result = optimizePdfBytes(original, {
          removeUnusedObjects: true,
          deduplicateStreams: true,
        });
        bytes = result.bytes;
        const pdf = new TextDecoder("latin1").decode(bytes);
        optimization = {
          removed: result.removedObjectCount,
          deduplicated: result.deduplicatedStreamCount,
          contents: Array.from(pdf.matchAll(/\/Contents\s*\[([^\]]+)\]/g), (match) =>
            match[1].trim().replace(/\s+/g, " "),
          ),
        };
      } else if (operation === "form") {
        bytes = appendAcroFormFieldsToPdf(
          original,
          [
            {
              id: "owner",
              pageIndex: 1,
              type: "text",
              name: "Owner",
              defaultValue: "Vellum",
              rect,
            },
          ],
          [size, size],
        );
      } else {
        bytes = exportSearchablePdf(
          original,
          [{ pageIndex: 0, words: [{ text: "Record482", rect, confidence: 1 }] }],
          [size, size],
        );
      }

      const client = new PdfWorkerClient();
      async function read(data: Uint8Array) {
        const { pages } = await client.open(data, "reference.pdf");
        const texts = [];
        const fields = [];
        for (const { pageIndex } of pages) {
          const { fullText } = await client.getPageText(pageIndex);
          texts.push(fullText.replace(/\s+/g, ""));
          for (const field of await client.getFormFields(pageIndex)) {
            fields.push({ pageIndex, name: field.name, value: field.value });
          }
        }
        return { texts, fields };
      }
      try {
        await client.init(new URL("/vellum-assets/wasm", location.href).href);
        const before = await read(bytes);
        const saved = await client.saveDocument();
        await client.close();
        const after = await read(saved);
        return { optimization, before, after };
      } finally {
        client.dispose();
      }
    },
    { url: apiUrl, source: twoPagePdf(), operation },
  );
}

for (const operation of ["optimize", "form", "ocr"] as const) {
  test(`PDF references survive ${operation} and Worker save/reopen (#1658)`, async ({ page }) => {
    const { optimization, before, after } = await roundTrip(page, operation);
    if (operation === "optimize") {
      expect(optimization).toEqual({
        removed: 0,
        deduplicated: 1,
        contents: ["6 0 R 10 0 R", "6 0 R 11 0 R"],
      });
    }
    const expectedFields = [{ pageIndex: 1, name: "Project", value: "Alpha" }];
    if (operation === "form") {
      expectedFields.push({ pageIndex: 1, name: "Owner", value: "Vellum" });
    }
    for (const { texts, fields } of [before, after]) {
      expect(texts).toHaveLength(2);
      expect(texts[0]).toContain("SharedheadingFirstpage");
      expect(texts[1]).toContain("SharedheadingSecondpage");
      expect(texts[0].includes("Record482")).toBe(operation === "ocr");
      expect(texts[1]).not.toContain("Record482");
      expect(fields).toEqual(expectedFields);
    }
  });
}

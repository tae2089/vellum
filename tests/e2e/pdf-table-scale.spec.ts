import { mkdir, writeFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { replaceDocument } from "./replace-document";

const apiUrl = `/@fs/${resolve("packages/core/dist/index.js").replaceAll(sep, "/")}`;
const expectedCsv = "ID,Name\n01,Kim\n02,Lee";

const regularRows = [
  { top: 0, cells: ["ID", "Name"] },
  { top: 18, cells: ["01", "Kim"] },
  { top: 36, cells: ["02", "Lee"] },
];

// Source columns and fonts are uniformly scaled in the PDF, before PDFium reads the glyph boxes.
function tablePdf(scale: number, rows = regularRows): Buffer {
  const height = (rows.at(-1)?.top ?? 0) + 64;
  const stream = rows
    .flatMap(({ top, cells }) =>
      cells.map(
        (text, x) =>
          `BT /F1 ${10 * scale} Tf ${(20 + x * 100) * scale} ${(height - 20 - top) * scale} Td (${text}) Tj ET`,
      ),
    )
    .join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${220 * scale} ${height * scale}] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const entries = ["0000000000 65535 f "];
  for (const [index, body] of objects.entries()) {
    entries.push(`${String(pdf.length).padStart(10, "0")} 00000 n `);
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  }
  const offset = pdf.length;
  pdf += `xref\n0 ${entries.length}\n${entries.join("\n")}\n`;
  pdf += `trailer\n<< /Size ${entries.length} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`;
  return Buffer.from(pdf, "ascii");
}

async function extractTables(viewer: Locator, maxRowGap?: number) {
  return viewer.evaluate(
    async (el, { url, maxRowGap }) => {
      const {
        extractStructuredData,
        tableToCsv,
      }: typeof import("../../packages/core/src/index.js") = await import(url);
      const engine = (el as VellumViewerElement).getEngine();
      const page = await engine.getPageText(0);
      const spans = page.spans.map(({ text, rect }) => ({
        pageIndex: 0,
        text,
        x: rect.left * page.pageWidth,
        y: rect.top * page.pageHeight,
        width: rect.width * page.pageWidth,
        height: rect.height * page.pageHeight,
      }));
      const data = extractStructuredData(spans, { maxRowGap });
      return { spans, data, csv: data.tables.map((table) => tableToCsv(table)) };
    },
    { url: apiUrl, maxRowGap },
  );
}

test("extracts the same table from original and quarter-scale PDFs #4155", async ({
  page,
}, info) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  const evidence = process.env.VELLUM_TABLE_EVIDENCE;
  for (const scale of [1, 0.25]) {
    await replaceDocument(viewer, {
      name: `table-${scale}.pdf`,
      mimeType: "application/pdf",
      buffer: tablePdf(scale),
    });
    const result = await extractTables(viewer);
    // Retain the SDK output and input boxes, including the baseline on assertion failure.
    if (evidence && info.project.name === "chromium") {
      await mkdir(evidence, { recursive: true });
      await writeFile(resolve(evidence, `table-${scale}.json`), JSON.stringify(result, null, 2));
      await writeFile(resolve(evidence, `table-${scale}.csv`), result.csv.join("\n\n"));
    }
    expect(result.csv).toEqual([expectedCsv]);
  }
});

test("extracts separately spaced tables from real PDFium spans #4156", async ({ page }, info) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  const rows = [
    ...regularRows.slice(0, 2),
    { top: 700, cells: ["Qty", "Price"] },
    { top: 718, cells: ["2", "500"] },
  ];
  await replaceDocument(viewer, {
    name: "split-tables.pdf",
    mimeType: "application/pdf",
    buffer: tablePdf(1, rows),
  });
  const result = await extractTables(viewer);
  const merged = await extractTables(viewer, 720);
  const evidence = process.env.VELLUM_TABLE_EVIDENCE;
  if (evidence) {
    await mkdir(evidence, { recursive: true });
    await writeFile(
      resolve(evidence, `spacing-${info.project.name}.json`),
      JSON.stringify({ result, merged }, null, 2),
    );
    await writeFile(resolve(evidence, `spacing-${info.project.name}.csv`), result.csv.join("\n\n"));
  }
  expect(result.csv).toEqual(["ID,Name\n01,Kim", "Qty,Price\n2,500"]);
  expect(merged.csv).toEqual(["ID,Name\n01,Kim\nQty,Price\n2,500"]);
});

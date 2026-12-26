import path from "node:path";
import { expect, test } from "@playwright/test";

const core = path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/");
const pageWidth = 2384;
const pageHeight = 1684;
const boxes = [
  { name: "reference", width: 0.4, height: 0.12 },
  { name: "wide", width: 0.85, height: 0.12 },
  { name: "tall", width: 0.4, height: 0.8 },
];

// One blank landscape A1 page per case, so neither another annotation nor
// existing page content can enter a measured text region.
function blankPages() {
  const kids = boxes.map((_, index) => `${index + 3} 0 R`).join(" ");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${kids}] /Count ${boxes.length} >>`,
    ...boxes.map(
      () =>
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << >> >>`,
    ),
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  const size = objects.length + 1;
  pdf += `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  return `${pdf}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
}

test("flattened 48 pt Korean text keeps its size and proportions across wide and tall A1 boxes (#1538)", async ({
  page,
}) => {
  await page.goto("/");
  const result = await page.evaluate(
    async ({ url, pdf, boxes, pageWidth, pageHeight }) => {
      const { PdfWorkerClient }: typeof import("../../packages/core/src/index.js") = await import(
        url
      );
      const rects = boxes.map(({ width, height }) => ({ x: 0.06, y: 0.08, width, height }));

      function measure(pixels: Uint8ClampedArray, rect: (typeof rects)[number]) {
        // At 1 px/pt, inset by 4 pt to exclude the FreeText border on all sides.
        const x0 = Math.ceil(rect.x * pageWidth) + 4;
        const y0 = Math.ceil(rect.y * pageHeight) + 4;
        const x1 = Math.floor((rect.x + rect.width) * pageWidth) - 4;
        const y1 = Math.floor((rect.y + rect.height) * pageHeight) - 4;
        let left = x1;
        let top = y1;
        let right = -1;
        let bottom = -1;
        let ink = 0;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            if (pixels[4 * (y * pageWidth + x)] > 145) continue;
            ink++;
            left = Math.min(left, x);
            right = Math.max(right, x);
            top = Math.min(top, y);
            bottom = Math.max(bottom, y);
          }
        }
        const width = right - left + 1;
        const height = bottom - top + 1;
        return { width, height, aspect: width / height, ink };
      }

      const client = new PdfWorkerClient();
      try {
        await client.init(new URL("/vellum-assets/wasm", location.href).href);
        await client.open(new TextEncoder().encode(pdf), "landscape-a1.pdf");
        for (const [pageIndex, rect] of rects.entries()) {
          await client.addAnnotation({
            id: boxes[pageIndex].name,
            pageIndex,
            rect,
            color: { r: 12, g: 28, b: 52, a: 255 },
            author: null,
            createdAt: null,
            kind: { type: "freeText", text: "한글 글상자 크기 비교", fontSize: 48 },
          });
        }
        const bytes = await client.saveDocument({ includeAnnotations: true, flatten: true });
        await client.close();
        const { pages } = await client.open(bytes, "flattened-a1.pdf");
        const measurements = [];
        for (const [pageIndex, rect] of rects.entries()) {
          const pixels = await client.render(pageIndex, pageWidth, pageHeight, 0);
          measurements.push(measure(pixels, rect));
        }
        return { pages, measurements };
      } finally {
        client.dispose();
      }
    },
    { url: `/@fs/${core}`, pdf: blankPages(), boxes, pageWidth, pageHeight },
  );
  expect(result.pages).toHaveLength(boxes.length);
  for (const sheet of result.pages) {
    expect(sheet).toMatchObject({ width: pageWidth, height: pageHeight });
  }

  const [reference] = result.measurements;
  expect(reference.width).toBeGreaterThan(200);
  expect(reference.width).toBeLessThan(620);
  expect(reference.height).toBeGreaterThan(20);
  expect(reference.height).toBeLessThan(62);
  expect(reference.ink).toBeGreaterThan(700);

  // Compare within one browser. Raster resolution and antialiasing can move
  // edges by a few pixels even when the physical font size is unchanged.
  for (const [index, measured] of result.measurements.entries()) {
    if (index === 0) continue;
    const description = `${boxes[index].name} box: ${JSON.stringify({ reference, measured })}`;
    expect.soft(measured.ink, description).toBeGreaterThan(700);
    expect.soft(Math.abs(measured.width / reference.width - 1), description).toBeLessThan(0.06);
    expect.soft(Math.abs(measured.height / reference.height - 1), description).toBeLessThan(0.11);
    expect.soft(Math.abs(measured.aspect / reference.aspect - 1), description).toBeLessThan(0.14);
  }
});

import path from "node:path";
import { expect, test } from "@playwright/test";

const core = path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/");
const width = 360;
const height = 220;
const rotations = [0, 0, 90, 180, 270];
const header = "WWMMWWMMWWMMWWMMWW";
const footer = "llllttttllll";
const labels = ["WM000245", "WM000246", "WM000247", "WM000248", "WM000249"];

// Every visible page is 360×220 pt. Keep the first at the normal origin, then
// offset the crop and swap the unrotated dimensions for the two quarter-turns.
function blankPages(): string {
  const kids = rotations.map((_, index) => `${index + 3} 0 R`).join(" ");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${rotations.length} /Kids [${kids}] >>`,
    ...rotations.map((rotation, index) => {
      const box =
        rotation % 180 ? [36, 44, 36 + height, 44 + width] : [36, 44, 36 + width, 44 + height];
      const bounds =
        index === 0
          ? `/MediaBox [0 0 ${width} ${height}]`
          : `/MediaBox [0 0 480 480] /CropBox [${box.join(" ")}]`;
      return `<< /Type /Page /Parent 2 0 R ${bounds} /Rotate ${rotation} /Resources << >> >>`;
    }),
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const start = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return start;
  });
  const xref = pdf.length;
  const size = objects.length + 1;
  pdf += `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  return `${pdf}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
}

for (const style of [{}, { marginPt: 29, fontSize: 15 }, { marginPt: 25, fontSize: 21 }]) {
  const margin = style.marginPt ?? 24;
  test(`right-aligned headers, footers and Bates numbers end at the ${margin} pt visible margin (#1444)`, async ({
    page,
  }) => {
    await page.goto("/");
    const stamped = await page.evaluate(
      async ({ url, source, header, footer, style }) => {
        const {
          applyHeadersFootersAndBates,
          PdfWorkerClient,
        }: typeof import("../../packages/core/src/index.js") = await import(url);
        const { bytes, warnings, batesLabels } = applyHeadersFootersAndBates(
          new TextEncoder().encode(source),
          {
            ...style,
            headerRight: header,
            footerRight: footer,
            prefix: "WM",
            digits: 6,
            startNumber: 245,
            position: "bottom-right",
          },
        );
        const scale = 4;
        function lastInk(pixels: Uint8ClampedArray, width: number, y: number) {
          for (let x = width - 1; x >= 0; x--) {
            if (pixels[4 * (y * width + x)] < 192) return x;
          }
          return -1;
        }
        // Measure the three ink bands without relying on the PDF text metrics.
        // Each line has at least one continuous full-height letter.
        function inkEnds(pixels: Uint8ClampedArray, width: number, height: number) {
          const ends: number[] = [];
          let right = -1;
          for (let y = 0; y < height * scale; y++) {
            const last = lastInk(pixels, width * scale, y);
            if (last !== -1) right = Math.max(right, last);
            else if (right !== -1) {
              ends.push((right + 1) / scale);
              right = -1;
            }
          }
          if (right !== -1) ends.push((right + 1) / scale);
          return ends;
        }
        const client = new PdfWorkerClient();
        try {
          await client.init(new URL("/vellum-assets/wasm", location.href).href);
          const { pages } = await client.open(bytes, "stamped.pdf");
          const results = [];
          for (const { pageIndex, rotation, width, height } of pages) {
            const objects = await client.getTextObjects(pageIndex);
            objects.sort((a, b) => a.rect.top - b.rect.top);
            const pixels = await client.render(pageIndex, width * scale, height * scale, 0);
            results.push({
              pageIndex,
              rotation,
              width,
              height,
              texts: objects.map(({ text }) => text),
              headerLeft: objects[0].rect.left * width,
              bounds: objects.map(({ rect }) => (rect.left + rect.width) * width),
              ends: inkEnds(pixels, width, height),
            });
          }
          return { warnings, batesLabels, results };
        } finally {
          client.dispose();
        }
      },
      { url: `/@fs/${core}`, source: blankPages(), header, footer, style },
    );

    expect(stamped.warnings).toEqual([]);
    expect(stamped.batesLabels).toEqual(labels);
    expect(stamped.results).toHaveLength(rotations.length);
    for (const [index, result] of stamped.results.entries()) {
      const expected = [header, labels[index], footer];
      expect(result).toMatchObject({
        pageIndex: index,
        width,
        height,
        rotation: rotations[index],
        texts: expected,
      });
      expect(result.ends).toHaveLength(expected.length);
      // At 21 pt the original heading exceeds the usable line width.
      if (style.fontSize === 21) {
        expect(result.headerLeft).toBeGreaterThanOrEqual(margin - width / 10000);
        expect(result.headerLeft).toBeLessThanOrEqual(margin + 2);
      }
      for (const [row, text] of expected.entries()) {
        const name = `Page ${index + 1}, ${result.rotation}°, ${text}`;
        const gap = width - margin - result.ends[row];
        expect(gap, `${name} ink outside the margin`).toBeGreaterThanOrEqual(0);
        expect(gap, `${name} ink too far left`).toBeLessThanOrEqual(2);
        // PDFium reports object bounds on a normalized 1/10000 display grid.
        const objectGap = width - margin - result.bounds[row];
        expect(objectGap, `${name} bounds outside the margin`).toBeGreaterThanOrEqual(
          -width / 10000,
        );
        expect(objectGap, `${name} bounds too far left`).toBeLessThanOrEqual(2);
      }
    }
  });
}

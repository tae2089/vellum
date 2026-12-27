import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";
import { evidence } from "./edit-fixture";

const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:pPr><w:jc w:val="distribute"/></w:pPr><w:r><w:t>ABCD</w:t></w:r></w:p>
<w:p><w:r><w:rPr><w:fitText w:val="3000"/></w:rPr><w:t>WIDE</w:t></w:r></w:p>
<w:p><w:r><w:t>NORMAL</w:t></w:r></w:p>
<w:sectPr><w:pgSz w:w="12000" w:h="16000"/><w:pgMar w:left="1200" w:right="1200" w:top="1200" w:bottom="1200"/></w:sectPr>
</w:body></w:document>`;
test("DOCX distributes a single line and fits a run to 150 pt #2414", async ({ page: p }) => {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "fit.docx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(
      buildStoredZip([{ name: "word/document.xml", data: new TextEncoder().encode(xml) }]),
    ),
  });
  const layer = p.locator(".page-slot .text-layer").first();
  await expect(layer).toContainText("NORMAL");
  const canvas = p.locator(".page-slot canvas").first();
  await expect
    .poll(() =>
      canvas.evaluate((c: HTMLCanvasElement) => {
        const ctx = c.getContext("2d");
        if (!ctx) return [];
        const data = ctx.getImageData(0, 0, c.width, c.height).data;
        const widths: number[] = [];
        let left = c.width,
          right = 0;
        function scan(y: number) {
          let ink = false;
          for (let x = 0; x < c.width; x++) {
            const i = (y * c.width + x) * 4;
            if (data[i + 3] && data[i] < 160) {
              ink = true;
              left = Math.min(x, left);
              right = Math.max(x, right);
            }
          }
          return ink;
        }
        for (let y = 0; y < c.height; y++) {
          if (scan(y) || left >= right) continue;
          widths.push(Math.round(((right - left) * 600) / c.width));
          left = c.width;
          right = 0;
        }
        return [widths[0] > 450, widths[1] > 120, widths[1] < 165, widths[2] < 100];
      }),
    )
    .toEqual([true, true, true, true]);
  const widths = await layer
    .locator("span")
    .evaluateAll((spans) =>
      spans.map((s) =>
        Math.round(
          (s.getBoundingClientRect().width * 600) /
            (s.parentElement?.getBoundingClientRect().width || 1),
        ),
      ),
    );
  expect(widths[0]).toBeGreaterThan(465);
  expect(widths[1]).toBeCloseTo(150, -1);
  expect(widths[2]).toBeLessThan(100);
  await evidence(p, 2414);
});

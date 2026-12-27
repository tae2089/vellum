import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";
import { button } from "./edit-fixture";

test("DOCX final section balances short paragraphs into two columns with the requested gap #2409", async ({
  page: p,
}, info) => {
  const paras = Array.from(
    { length: 8 },
    (_, i) => `<w:p><w:r><w:t>Column row ${i + 1}</w:t></w:r></w:p>`,
  ).join("");
  const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paras}<w:sectPr><w:cols w:num="2" w:space="720"/></w:sectPr></w:body></w:document>`;
  const bytes = buildStoredZip([
    { name: "word/document.xml", data: new TextEncoder().encode(xml) },
  ]);
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "columns.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: Buffer.from(bytes),
  });
  await expect(button(p, "Page 1")).toBeVisible();
  const canvas = p.locator(".viewport canvas").first();
  await expect
    .poll(() =>
      canvas.evaluate(
        (c: HTMLCanvasElement) =>
          c.width > 0 && c.height > 0 && c.getContext("2d")?.getImageData(4, 4, 1, 1).data[3],
      ),
    )
    .toBe(255);
  if (process.env.VELLUM_EVIDENCE && info.project.name === "wc")
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2409.png` });
  const cols = await canvas.evaluate((c: HTMLCanvasElement) => {
    const { width, height } = c;
    const ctx = c.getContext("2d");
    if (!ctx) return [];
    const { data } = ctx.getImageData(0, 0, width, height);
    return [0, 1].map((index) => {
      let first = width;
      let rows = 0;
      let active = false;
      for (let y = 0; y < height; y++) {
        let ink = false;
        for (
          let x = Math.floor((index * width) / 2);
          x < Math.floor(((index + 1) * width) / 2);
          x++
        ) {
          const i = 4 * (y * width + x);
          if (data[i + 3] === 255 && data[i] < 150) {
            ink = true;
            first = Math.min(first, x);
            break;
          }
        }
        if (!active && ink) rows++;
        active = ink;
      }
      return { rows, x: Math.round((first * 595) / width) };
    });
  });
  expect(cols.map((c) => c.rows)).toEqual([4, 4]);
  expect(Math.abs(cols[1].x - cols[0].x - (595 - 108 + 36) / 2)).toBeLessThan(2);
});

import { expect, test } from "@playwright/test";
import { cell, openTable, table } from "../docx-table-fixture";

test("DOCX shows a separate foreground pattern on paragraph and cell backgrounds #3368", async ({
  page,
}) => {
  const body =
    '<w:p><w:pPr><w:shd w:val="pct25" w:color="C00000" w:fill="FFFF00"/></w:pPr><w:r><w:t>Paragraph pattern</w:t></w:r></w:p>';
  const blue = '<w:shd w:val="pct25" w:color="0000C0" w:fill="00FFFF"/>';
  const canvas = await openTable(page, body + table(`<w:tr>${cell("Cell pattern", blue)}</w:tr>`));
  const counts = await canvas.evaluate((element) => {
    const canvas = element as HTMLCanvasElement;
    const pixels =
      canvas.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height).data ?? [];
    const hits = new Map([
      [0xc00000, 0],
      [0x0000c0, 0],
      [0xffff00, 0],
      [0x00ffff, 0],
    ]);
    for (let i = 0; i < pixels.length; i += 4) {
      const color = pixels[i] * 65536 + pixels[i + 1] * 256 + pixels[i + 2];
      const count = hits.get(color);
      if (count !== undefined) hits.set(color, count + 1);
    }
    return {
      red: hits.get(0xc00000),
      blue: hits.get(0x0000c0),
      yellow: hits.get(0xffff00),
      cyan: hits.get(0x00ffff),
    };
  });
  expect(counts.yellow).toBeGreaterThan(100);
  expect(counts.cyan).toBeGreaterThan(100);
  expect(counts.red).toBeGreaterThan(100);
  expect(counts.blue).toBeGreaterThan(100);
});

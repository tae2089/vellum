import { expect, test } from "@playwright/test";
import { captureTable, paragraph } from "../docx-table-fixture";
import { anchor, emu, openFloats, picture, spans } from "./float-fixture";

test("#2931 DOCX wrapped picture does not cover earlier paragraphs", async ({ page: p }, info) => {
  const image = anchor(picture, {
    vertical: `<wp:positionV relativeFrom="page"><wp:posOffset>${emu(72)}</wp:posOffset></wp:positionV>`,
    wrap: '<wp:wrapSquare wrapText="bothSides"/>',
  });
  const before = Array.from({ length: 6 }, (_, i) => paragraph(`earlier${i}`)).join("");
  await openFloats(p, `${before}<w:p>${image}<w:r><w:t>anchoring</w:t></w:r></w:p>`);
  const found = await spans(p);
  const covered = found.filter((s) => s.text.startsWith("earlier"));
  expect(covered).toHaveLength(6);
  // The crimson picture starts below the last earlier line.
  const top = await p
    .locator('.page-slot[data-page="0"] canvas')
    .first()
    .evaluate((c: HTMLCanvasElement) => {
      const data = c.getContext("2d")?.getImageData((c.width * 100) / 595, 0, 1, c.height).data;
      for (let y = 0; data && y < c.height; y++)
        if ((data[y * 4] ?? 0) > 180 && (data[y * 4 + 1] ?? 255) < 80) return (y / c.height) * 842;
      return -1;
    });
  expect(top).toBeGreaterThan((covered.at(-1)?.y ?? 0) + 8);
  await captureTable(p, info, 2931);
});

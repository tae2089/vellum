import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { emu, openFloats, spans } from "./float-fixture";

test("#2596 DOCX text box with a table keeps its box", async ({ page: p }, info) => {
  const cell = (text: string) => `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
  const content = `<w:tbl><w:tblGrid><w:gridCol w:w="1600"/><w:gridCol w:w="1600"/></w:tblGrid><w:tr>${cell("left")}${cell("right")}</w:tr></w:tbl><w:p><w:r><w:t>under</w:t></w:r></w:p>`;
  const box = `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="${emu(200)}" cy="${emu(100)}"/><a:graphic><a:graphicData><wps:wsp><wps:spPr><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="FFFF00"/></a:solidFill></wps:spPr><wps:txbx><w:txbxContent>${content}</w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  await openFloats(p, box);
  const found = Object.fromEntries((await spans(p)).map((s) => [s.text, s]));
  expect(found.right?.y).toBeCloseTo(found.left?.y ?? 0, 0);
  expect((found.right?.x ?? 0) - (found.left?.x ?? 0)).toBeCloseTo(80, 0);
  const color = await p
    .locator('.page-slot[data-page="0"] canvas')
    .first()
    .evaluate((c: HTMLCanvasElement) =>
      Array.from(
        c.getContext("2d")?.getImageData((c.width * 154) / 595, (c.height * 130) / 842, 1, 1)
          .data ?? [],
      ).slice(0, 3),
    );
  expect(color).toEqual([255, 255, 0]);
  await captureTable(p, info, 2596);
});

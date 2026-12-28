import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { emu, openFloats, spans } from "./float-fixture";

test("#2596 DOCX text box with a table keeps its box and cells", async ({ page: p }, info) => {
  const cell = (text: string) => `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
  const edge = (side: string) => `<w:${side} w:val="single" w:sz="8" w:color="000000"/>`;
  const borders = `<w:tblPr><w:tblBorders>${["top", "left", "bottom", "right", "insideV"].map(edge).join("")}</w:tblBorders></w:tblPr>`;
  const content = `<w:tbl>${borders}<w:tblGrid><w:gridCol w:w="1800"/><w:gridCol w:w="1800"/></w:tblGrid><w:tr>${cell("a long cell text that has to wrap inside its own column")}${cell("right")}</w:tr></w:tbl><w:p><w:r><w:t>under</w:t></w:r></w:p>`;
  const spPr =
    '<a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:ln w="9525"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:ln>';
  const box = `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="${emu(220)}" cy="${emu(120)}"/><a:graphic><a:graphicData><wps:wsp><wps:spPr>${spPr}</wps:spPr><wps:txbx><w:txbxContent>${content}</w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  await openFloats(p, box);
  const found = await spans(p);
  const right = found.find((s) => s.text === "right");
  const under = found.find((s) => s.text === "under");
  const wrapped = found.filter((s) => s.text !== "right" && s.text !== "under");
  expect(wrapped.length).toBeGreaterThan(1);
  for (const span of wrapped) expect(span.x + span.width).toBeLessThanOrEqual((right?.x ?? 0) + 1);
  expect(under?.y).toBeGreaterThan(wrapped.at(-1)?.y ?? 0);
  // The black line between the two cells, left of the second cell's text.
  const dark = await p
    .locator('.page-slot[data-page="0"] canvas')
    .first()
    .evaluate(
      (c: HTMLCanvasElement, [x, y]) => {
        const left = (c.width * (x - 9)) / 595;
        const data = c
          .getContext("2d")
          ?.getImageData(left, (c.height * y) / 842, (c.width * 9) / 595, 1).data;
        return Array.from(data ?? []).filter((v, i) => i % 4 === 0 && v < 100).length;
      },
      [right?.x ?? 0, (right?.y ?? 0) + 6],
    );
  expect(dark).toBeGreaterThan(0);
  await captureTable(p, info, 2596);
});

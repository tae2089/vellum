import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { anchor, emu, openFloats, spans, words } from "./float-fixture";

const textbox =
  '<wps:wsp><wps:spPr><a:prstGeom prst="rect"/><a:ln><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:ln></wps:spPr><wps:txbx><w:txbxContent><w:p><w:r><w:t>Boxed</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp>';

test("#2610 DOCX floating text box keeps its place and wraps text", async ({ page: p }, info) => {
  const box = anchor(textbox, {
    horizontal: `<wp:positionH relativeFrom="column"><wp:posOffset>${emu(200)}</wp:posOffset></wp:positionH>`,
    wrap: '<wp:wrapTight wrapText="bothSides"/>',
  });
  await openFloats(p, `<w:p>${box}<w:r><w:t>${words(200)}</w:t></w:r></w:p>`);
  const rows = (await spans(p)).filter((s) => s.y < 54 + 55 && s.text.startsWith("word"));
  // Text starts level with the box and runs on both sides of it.
  expect(rows[0]?.y).toBeLessThan(60);
  expect(rows.some((s) => s.x + s.width <= 254)).toBe(true);
  expect(rows.some((s) => s.x >= 354)).toBe(true);
  await captureTable(p, info, 2610);
});

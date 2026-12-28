import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { anchor, emu, openFloats, picture, spans, words } from "./float-fixture";

const at = (position: string) => `<wp:positionH relativeFrom="column">${position}</wp:positionH>`;
const image = (position: string, side: string) =>
  anchor(picture, { horizontal: at(position), wrap: `<wp:wrapSquare wrapText="${side}"/>` });
const offset = (pt: number) => `<wp:posOffset>${emu(pt)}</wp:posOffset>`;
const paragraph = (content: string) => `<w:p>${content}<w:r><w:t>${words(90)}</w:t></w:r></w:p>`;

test("#2932 DOCX text flows on the sides wrapText names", async ({ page: p }, info) => {
  await openFloats(p, paragraph(image("<wp:align>center</wp:align>", "bothSides")));
  const rows = (await spans(p)).filter((s) => s.y < 54 + 55);
  expect(rows.some((s) => s.x + s.width < 297)).toBe(true);
  expect(rows.some((s) => s.x > 297)).toBe(true);
  await captureTable(p, info, 2932);

  await openFloats(p, paragraph(image(offset(120), "left")));
  for (const s of (await spans(p)).filter((s) => s.y < 54 + 55))
    expect(s.x + s.width).toBeLessThan(54 + 120);

  await openFloats(p, paragraph(image(offset(250), "right")));
  for (const s of (await spans(p)).filter((s) => s.y < 54 + 55))
    expect(s.x).toBeGreaterThan(54 + 350);
});

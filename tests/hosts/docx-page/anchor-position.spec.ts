import { expect, type Page, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { anchor, emu, openFloats, picture, words } from "./float-fixture";

const position = (axis: "H" | "V", from: string, value: string) =>
  `<wp:position${axis} relativeFrom="${from}">${value}</wp:position${axis}>`;
const align = (value: string) => `<wp:align>${value}</wp:align>`;
const offset = (pt: number) => `<wp:posOffset>${emu(pt)}</wp:posOffset>`;
const box = { width: 40, height: 40 };

/** Whether the crimson picture covers the point, given in points of an A4 page. */
const red = (p: Page, x: number, y: number) =>
  p
    .locator('.page-slot[data-page="0"] canvas')
    .first()
    .evaluate(
      (c: HTMLCanvasElement, [px, py]) => {
        const data = c
          .getContext("2d")
          ?.getImageData((c.width * px) / 595, (c.height * py) / 842, 1, 1).data;
        return Boolean(data && data[0] > 180 && data[1] < 80);
      },
      [x, y],
    );

const open = (p: Page, pictures: string[]) =>
  openFloats(p, `<w:p>${pictures.join("")}<w:r><w:t>${words(20)}</w:t></w:r></w:p>`);

test("#2931 DOCX floating pictures follow positionV", async ({ page: p }, info) => {
  await open(p, [
    anchor(picture, { ...box, vertical: position("V", "paragraph", offset(60)) }),
    anchor(picture, {
      ...box,
      horizontal: position("H", "column", offset(200)),
      vertical: position("V", "page", align("bottom")),
    }),
    anchor(picture, {
      ...box,
      horizontal: position("H", "column", offset(300)),
      vertical: position("V", "margin", align("center")),
    }),
  ]);
  await expect.poll(() => red(p, 74, 134)).toBe(true);
  expect(await red(p, 74, 74)).toBe(false);
  expect(await red(p, 274, 822)).toBe(true);
  expect(await red(p, 374, 421)).toBe(true);
  await captureTable(p, info, 2931);
});

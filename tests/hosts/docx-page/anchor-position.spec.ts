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

test("#2933 DOCX floating pictures use margin areas and inside/outside", async ({
  page: p,
}, info) => {
  const top = position("V", "paragraph", offset(0));
  const low = position("V", "paragraph", offset(100));
  const at = (from: string, value: string, vertical: string) =>
    anchor(picture, { ...box, horizontal: position("H", from, align(value)), vertical });
  await open(p, [
    at("leftMargin", "left", top),
    at("rightMargin", "right", top),
    at("page", "inside", low),
    at("page", "outside", low),
  ]);
  await expect.poll(() => red(p, 10, 74)).toBe(true);
  expect(await red(p, 585, 74)).toBe(true);
  expect(await red(p, 10, 174)).toBe(true);
  expect(await red(p, 585, 174)).toBe(true);
  expect(await red(p, 74, 74)).toBe(false);
  await captureTable(p, info, 2933);
});

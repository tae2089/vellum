import { expect, test } from "@playwright/test";
import { anchor, emu, openFloats, picture } from "./float-fixture";

/** Red and green of the pixel at a point of the first page, in points. */
async function colorAt(p: import("@playwright/test").Page, x: number, y: number) {
  return p
    .locator('.page-slot[data-page="0"] canvas')
    .first()
    .evaluate(
      (canvas: HTMLCanvasElement, [x, y]) => {
        const scale = canvas.width / 595;
        const data = canvas.getContext("2d")?.getImageData(x * scale, y * scale, 1, 1).data;
        return data ? `${data[0]},${data[1]}` : "";
      },
      [x, y] as const,
    );
}

test("#3496 DOCX picture above its paragraph keeps off an empty shaded cell", async ({
  page: p,
}) => {
  const table =
    '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:trPr><w:trHeight w:val="1200" w:hRule="exact"/></w:trPr><w:tc><w:tcPr><w:shd w:fill="00FF00"/></w:tcPr><w:p/></w:tc></w:tr></w:tbl>';
  const placed = anchor(picture, {
    width: 100,
    height: 60,
    vertical: `<wp:positionV relativeFrom="page"><wp:posOffset>${emu(72)}</wp:posOffset></wp:positionV>`,
    wrap: '<wp:wrapSquare wrapText="bothSides"/>',
  });
  await openFloats(p, `${table}<w:p/><w:p/><w:p>${placed}<w:r><w:t>body</w:t></w:r></w:p>`);
  // The cell is painted first; then its own green must still show where the picture was asked.
  await expect.poll(() => colorAt(p, 200, 90)).toBe("0,255");
  expect(await colorAt(p, 100, 90)).toBe("0,255");
});

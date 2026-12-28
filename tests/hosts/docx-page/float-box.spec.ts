import { expect, test } from "@playwright/test";
import { anchor, openFloats, picture, words } from "./float-fixture";

test("#3412 DOCX shading of a paragraph beside a picture covers the text below it", async ({
  page: p,
}) => {
  const float = anchor(picture, { wrap: '<wp:wrapSquare wrapText="bothSides"/>' });
  await openFloats(
    p,
    `<w:p><w:pPr><w:shd w:fill="00FF00"/></w:pPr>${float}<w:r><w:t>${words(200)}</w:t></w:r></w:p>`,
  );
  // Near the right margin below the picture: white without the fix, the paragraph's green with it.
  const shade = () =>
    p
      .locator('.page-slot[data-page="0"] canvas')
      .first()
      .evaluate((canvas: HTMLCanvasElement) => {
        const scale = canvas.width / 595;
        const data = canvas.getContext("2d")?.getImageData(515 * scale, 150 * scale, 25 * scale, 1);
        let green = 0;
        for (let i = 0; data && i < data.data.length; i += 4)
          if (data.data[i] === 0 && data.data[i + 1] === 255) green++;
        return green > 0;
      });
  await expect.poll(shade).toBe(true);
});

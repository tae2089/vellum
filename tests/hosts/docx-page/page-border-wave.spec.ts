import { expect, test } from "@playwright/test";
import { openFloats } from "./float-fixture";

test("#3428 DOCX wave page border is not a straight line", async ({ page: p }) => {
  const border = '<w:top w:val="wave" w:sz="24" w:space="24" w:color="FF0000"/>';
  await openFloats(
    p,
    `<w:p><w:r><w:t>body</w:t></w:r></w:p><w:sectPr><w:pgBorders w:offsetFrom="page">${border}</w:pgBorders></w:sectPr>`,
  );
  // Rows of the page that carry red near the top edge: a straight 3pt line covers about three.
  const rows = () =>
    p
      .locator('.page-slot[data-page="0"] canvas')
      .first()
      .evaluate((canvas: HTMLCanvasElement) => {
        const scale = canvas.width / 595;
        let red = 0;
        for (let y = 10; y < 40; y++) {
          const data = canvas
            .getContext("2d")
            ?.getImageData(100 * scale, y * scale, 100 * scale, 1);
          if (data?.data.some((v, i) => i % 4 === 0 && v > 200 && data.data[i + 1] === 0)) red++;
        }
        return red;
      });
  await expect.poll(rows).toBeGreaterThan(5);
});

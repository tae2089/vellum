import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";
import { button } from "../edit-fixture";

test("#2509 DOCX page borders follow display, offset and style", async ({ page: p }, info) => {
  const edge = (side: string) =>
    `<w:${side} w:val="double" w:sz="16" w:space="24" w:color="FF0000"/>`;
  const borders = `<w:pgBorders w:display="firstPage" w:offsetFrom="page">${["top", "left", "bottom", "right"].map(edge).join("")}</w:pgBorders>`;
  await openTable(
    p,
    `<w:p><w:r><w:t>one</w:t></w:r></w:p><w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>two</w:t></w:r></w:p><w:sectPr>${borders}</w:sectPr>`,
  );
  /** Separate red lines crossed going down the middle of the top 60pt. */
  const lines = (page: number) =>
    p
      .locator(`.page-slot[data-page="${page}"] canvas`)
      .first()
      .evaluate((c: HTMLCanvasElement) => {
        const data = c
          .getContext("2d")
          ?.getImageData(c.width / 2, 0, 1, (c.height * 60) / 842).data;
        let count = 0;
        let inside = false;
        for (let i = 0; data && i < data.length; i += 4) {
          const red = data[i] > 200 && data[i + 1] < 150;
          if (red && !inside) count++;
          inside = red;
        }
        return count;
      });
  await expect.poll(() => lines(0)).toBe(2);
  await captureTable(p, info, 2509);
  await button(p, "Page 2").click();
  await expect(p.locator('.page-slot[data-page="1"] .text-layer')).toContainText("two");
  await expect.poll(() => lines(1)).toBe(0);
});

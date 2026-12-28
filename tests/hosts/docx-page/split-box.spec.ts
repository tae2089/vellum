import { expect, type Page, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";
import { button } from "../edit-fixture";

/** Whether the paragraph shading shows left of the middle of the page, under its first line. */
const shaded = (p: Page, page: number) =>
  p
    .locator(`.page-slot[data-page="${page}"] canvas`)
    .first()
    .evaluate((c: HTMLCanvasElement) => {
      const data = c
        .getContext("2d")
        ?.getImageData((c.width * 56) / 595, (c.height * 56) / 842, 1, 1).data;
      return Boolean(data && data[2] < 230 && data[0] > 240);
    });

test("#2954 DOCX paragraph shading continues on the next page", async ({ page: p }, info) => {
  const words = Array.from({ length: 1500 }, (_, i) => `word${i}`).join(" ");
  await openTable(
    p,
    `<w:p><w:pPr><w:shd w:fill="FFF2CC"/></w:pPr><w:r><w:t>${words}</w:t></w:r></w:p>`,
  );
  await expect.poll(() => shaded(p, 0)).toBe(true);
  await button(p, "Page 2").click();
  await expect.poll(() => shaded(p, 1)).toBe(true);
  await captureTable(p, info, 2954);
});

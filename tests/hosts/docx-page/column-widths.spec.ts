import { expect, test } from "@playwright/test";
import { captureTable, openTable, paragraph } from "../docx-table-fixture";

test("#2900 DOCX columns of different widths", async ({ page: p }, info) => {
  const words = Array.from({ length: 700 }, (_, i) => `word${i}`).join(" ");
  const cols =
    '<w:cols w:num="2" w:equalWidth="0"><w:col w:w="2000" w:space="720"/><w:col w:w="6300"/></w:cols>';
  await openTable(p, `${paragraph(words)}<w:sectPr>${cols}</w:sectPr>`);
  const extents = () =>
    p.locator('.page-slot[data-page="0"]').evaluate((slot) => {
      const outer = slot.getBoundingClientRect();
      const spans = [...(slot.querySelector(".text-layer")?.querySelectorAll("span") ?? [])];
      return spans.map((span) => {
        const box = span.getBoundingClientRect();
        return {
          left: (box.left - outer.left) / outer.width,
          width: box.width / outer.width,
        };
      });
    });
  // 100pt and 315pt columns of a 595pt page, 36pt apart.
  await expect.poll(async () => (await extents()).some((s) => s.left > 0.3)).toBe(true);
  const spans = await extents();
  const narrow = spans.filter((s) => s.left < 0.3);
  const wide = spans.filter((s) => s.left >= 0.3);
  expect(Math.max(...narrow.map((s) => s.width))).toBeLessThan(105 / 595);
  expect(Math.min(...wide.map((s) => s.left))).toBeCloseTo(190 / 595, 2);
  expect(Math.max(...wide.map((s) => s.width))).toBeGreaterThan(200 / 595);
  await captureTable(p, info, 2900);
});

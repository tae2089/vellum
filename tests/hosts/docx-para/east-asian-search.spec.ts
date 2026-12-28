import { expect, test } from "@playwright/test";
import { openTable } from "../docx-table-fixture";

test("DOCX highlights the matching glyph's row inside an East Asian text box #3369", async ({
  page,
}) => {
  const row = (attrs: string, text: string) =>
    `<w:p><w:r><w:rPr><w:sz w:val="72"/><w:eastAsianLayout ${attrs}/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  await openTable(
    page,
    row('w:vert="1"', "가나다라") + row('w:combine="1" w:combineBrackets="round"', "봄여름겨울"),
  );
  await page.locator('[data-action="toggle-search"]').click();
  const search = page.getByRole("search");
  const hit = page.locator(".search-hit.active").first();
  const bounds = async (term: string) => {
    await page.locator(".search-input").fill(term);
    await search.getByRole("button", { name: "Search", exact: true }).click();
    await expect(hit).toBeVisible();
    const box = await hit.boundingBox();
    expect(box).toBeTruthy();
    return box ?? { y: 0, height: 0 };
  };
  const first = await bounds("가");
  const last = await bounds("라");
  expect(first.height).toBeLessThan(65);
  expect(last.y - first.y).toBeGreaterThan(75);
  const top = await bounds("봄");
  const bottom = await bounds("울");
  expect(bottom.y - top.y).toBeGreaterThan(8);
});

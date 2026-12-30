import { expect, test } from "@playwright/test";
import { openTable } from "../docx-table-fixture";

test("Office whole-word search keeps a Devanagari vowel with its base letter #4109", async ({
  page,
}) => {
  await openTable(page, '<w:p><w:r><w:rPr><w:sz w:val="52"/></w:rPr><w:t>(कि)</w:t></w:r></w:p>');
  await expect(page.locator(".text-layer").first()).toContainText("कि");
  await page.locator('[data-action="toggle-search"]').click();
  await page.locator('[data-action="toggle-whole-word"]').click();
  const input = page.locator(".search-input");
  const submit = page.getByRole("search").getByRole("button", { name: "Search", exact: true });

  await input.fill("क");
  await submit.click();
  await expect(page.locator(".search-count")).toHaveText("No results");
  await expect(page.locator(".search-hit.active")).toHaveCount(0);

  await page.locator('[data-action="toggle-regex"]').click();
  await input.fill("कि");
  await submit.click();
  await expect(page.locator(".search-count")).toHaveText("1 / 1");
  await expect(page.locator(".search-hit.active").first()).toBeVisible();

  await input.fill("क");
  await page.locator('[data-action="toggle-whole-word"]').click();
  await submit.click();
  await expect(page.locator(".search-count")).toHaveText("1 / 1");
});

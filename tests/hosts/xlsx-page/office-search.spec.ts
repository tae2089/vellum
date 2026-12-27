import { expect, type Page, test } from "@playwright/test";
import { captureSheet, openStyledSheet } from "../xlsx-style-fixture";

function rows(texts: string[]) {
  return `<sheetData>${texts
    .map(
      (text, i) =>
        `<row r="${i + 1}"><c r="A${i + 1}" t="inlineStr"><is><t>${text}</t></is></c></row>`,
    )
    .join("")}</sheetData>`;
}

async function search(p: Page, query: string) {
  await p.locator(".search-input").fill(query);
  await p.locator(".search-bar").getByRole("button", { name: "Search", exact: true }).click();
}

test("ordinary space finds both displayed phrases including the uninterrupted one #2890", async ({
  page: p,
}, info) => {
  await openStyledSheet(p, "", rows(["공백 묶음", "공백\u00a0묶음"]));
  await p.locator('[data-action="toggle-search"]').click();
  await search(p, "공백 묶음");
  await expect(p.locator(".search-count")).toHaveText("1 / 2");
  const hits = p.locator(".search-hit");
  await expect(hits).toHaveCount(2);
  const first = await hits.nth(0).boundingBox();
  const second = await hits.nth(1).boundingBox();
  expect(first && second && second.y > first.y).toBe(true);
  await captureSheet(p, info, 2890);
});

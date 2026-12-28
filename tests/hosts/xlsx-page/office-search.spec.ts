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

test("composed and decomposed Korean and accents highlight in both cells #2889", async ({
  page: p,
}, info) => {
  const sample = "x 한글 café z";
  await openStyledSheet(p, "", rows([sample, sample.normalize("NFD")]));
  await p.locator('[data-action="toggle-search"]').click();
  const hits = p.locator(".search-hit");
  for (const query of ["한글", "한글".normalize("NFD"), "café"]) {
    await search(p, query);
    await expect(p.locator(".search-count")).toHaveText("1 / 2");
    await expect(hits).toHaveCount(2);
    const first = await hits.nth(0).boundingBox();
    const second = await hits.nth(1).boundingBox();
    if (!first || !second) throw new Error("Missing highlights");
    expect(second.y).toBeGreaterThan(first.y);
    // Same visible text, irrespective of UTF-16 length and minor font fallback differences.
    expect(second.width / first.width).toBeGreaterThan(0.75);
    expect(second.width / first.width).toBeLessThan(1.25);
  }
  await captureSheet(p, info, 2889);
});

test("clipped search text marks its whole cell instead of unrelated visible text #2938", async ({
  page: p,
}, info) => {
  const tail = `Visible ${"wide ".repeat(20)}TOKEN`;
  const head = `TOKEN ${"wide ".repeat(20)}ending`;
  const makeCell = (ref: string, text: string, extra = "") =>
    `<c r="${ref}" ${extra} t="inlineStr"><is><t>${text}</t></is></c>`;
  const sheet = `<sheetData><row r="1">${makeCell("A1", tail)}${makeCell("B1", "blocker")}</row><row r="2">${makeCell("C2", "blocker")}${makeCell("D2", head, 's="1"')}</row></sheetData>`;
  await openStyledSheet(
    p,
    '<cellXfs><xf/><xf applyAlignment="1"><alignment horizontal="right"/></xf></cellXfs>',
    sheet,
  );
  await p.locator('[data-action="toggle-search"]').click();
  const hits = p.locator(".search-hit");
  const measureWhole = async (cellText: string) => {
    await search(p, cellText);
    await expect(p.locator(".search-count")).toHaveText("1 / 1");
    return await hits.first().boundingBox();
  };
  const whole = [await measureWhole(tail), await measureWhole(head)];
  await search(p, "TOKEN");
  await expect(p.locator(".search-count")).toHaveText("1 / 2");
  await expect(hits).toHaveCount(2);
  for (const [i, fullCell] of whole.entries()) {
    const clipped = await hits.nth(i).boundingBox();
    if (!fullCell || !clipped) throw new Error("Missing highlights");
    expect(Math.abs(clipped.x - fullCell.x)).toBeLessThan(2);
    expect(Math.abs(clipped.width - fullCell.width)).toBeLessThan(2);
  }
  await captureSheet(p, info, 2938);
});

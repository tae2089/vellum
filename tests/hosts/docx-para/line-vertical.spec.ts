import { expect, test } from "@playwright/test";
import { captureTable, openTable, paragraph } from "../docx-table-fixture";
import { readTextPaint, recordTextPaint } from "./paint-fixture";

test("DOCX oversized text on an exact line keeps clear of the following line #2875", async ({
  page,
}, info) => {
  const exact =
    '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr><w:r><w:rPr><w:sz w:val="48"/></w:rPr><w:t>Large letters</w:t></w:r></w:p>';
  const next =
    '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="600" w:lineRule="atLeast"/></w:pPr><w:r><w:t>Readable next line</w:t></w:r></w:p>';
  await recordTextPaint(page);
  await openTable(page, paragraph("Reference heading") + exact + next);
  const paint = await readTextPaint(page);
  const large = paint.find(({ text }) => text === "Large letters");
  const normal = paint.find(({ text }) => text === "Readable next line");
  expect(large).toBeDefined();
  expect(normal).toBeDefined();
  expect((normal?.y ?? 0) - (large?.y ?? 0)).toBeGreaterThan(8);
  await captureTable(page, info, 2875);
});

test("DOCX shifted text reserves height and keeps its search hit on the ink #2587", async ({
  page,
}, info) => {
  const row = (text: string, position: number) =>
    `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr><w:r><w:rPr><w:position w:val="${position}"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  await recordTextPaint(page);
  const canvas = await openTable(
    page,
    row("Above control", 0) +
      row("Raised sample", 36) +
      row("Lowered sample", -36) +
      row("Below control", 0),
  );
  const paint = await readTextPaint(page);
  const y = (text: string) => {
    const p = paint.find((value) => value.text === text);
    expect(p, text).toBeDefined();
    return p?.y ?? 0;
  };
  expect(y("Raised sample") - y("Above control")).toBeGreaterThan(8);
  expect(y("Below control") - y("Lowered sample")).toBeGreaterThan(8);
  await page.locator('[data-action="toggle-search"]').click();
  await page.locator(".search-input").fill("Raised sample");
  await page.getByRole("search").getByRole("button", { name: "Search", exact: true }).click();
  const hit = page.locator(".search-hit.active").first();
  await expect(hit).toBeVisible();
  const baseline = await canvas.evaluate((element: HTMLCanvasElement, pointY) => {
    const rect = element.getBoundingClientRect();
    return rect.y + (pointY * rect.height) / element.height;
  }, y("Raised sample"));
  const bbox = await hit.boundingBox();
  expect(bbox).toBeTruthy();
  expect(bbox?.y ?? 0).toBeLessThan(baseline);
  expect((bbox?.y ?? 0) + (bbox?.height ?? 0)).toBeGreaterThan(baseline - 2);
  await captureTable(page, info, 2587);
});

test("DOCX aligns mixed-size glyphs by textAlignment #2614", async ({ page }, info) => {
  const modes = ["top", "center", "bottom"];
  const row = (mode: string) =>
    `<w:p><w:pPr><w:textAlignment w:val="${mode}"/></w:pPr><w:r><w:rPr><w:sz w:val="72"/></w:rPr><w:t>Big ${mode}</w:t></w:r><w:r><w:t xml:space="preserve"> small ${mode}</w:t></w:r></w:p>`;
  await recordTextPaint(page);
  await openTable(page, modes.map(row).join(""));
  const paint = await readTextPaint(page);
  const y = (label: string) => {
    const point = paint.find(({ text }) => text.trim() === label);
    expect(point, label).toBeDefined();
    return point?.y ?? 0;
  };
  const baselines = modes.map((mode) => y(`small ${mode}`) - y(`Big ${mode}`));
  expect(baselines[0] ?? 0).toBeLessThan((baselines[1] ?? 0) - 4);
  expect(baselines[1] ?? 0).toBeLessThan((baselines[2] ?? 0) - 4);
  expect(baselines[2] ?? 0).toBeGreaterThan(2);
  await captureTable(page, info, 2614);
});

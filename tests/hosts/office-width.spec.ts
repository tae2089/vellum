import { expect, test } from "@playwright/test";

for (const [name, query] of [
  ["rich-korean-sample.docx", "검증"],
  ["korean-sample.pptx", "발표"],
  ["korean-sample.hwp", "한글"],
]) {
  test(`#2384 mixed script highlights in ${name}`, async ({ page: p }, info) => {
    await p.goto("/");
    await p.locator("#file-picker").setInputFiles(`tests/fixtures/${name}`);
    const span = p.locator(".text-layer span").filter({ hasText: query }).first();
    await expect(span).toBeAttached();
    await p.locator('[data-action="toggle-search"]').click();
    await p.locator(".search-input").fill(query);
    await p.locator(".search-bar").getByRole("button", { name: "Search", exact: true }).click();
    const hit = p.locator(".search-hit.active").first();
    await expect(hit).toBeVisible();
    const text = await span.textContent();
    const run = await span.boundingBox();
    const highlight = await hit.boundingBox();
    if (!run || !highlight || !text) throw new Error("Missing run or search hit");
    // These wide Korean pairs occupy more space than their UTF-16 share of each mixed run.
    expect(highlight.width).toBeGreaterThan(((run.width * query.length) / text.length) * 1.04);
    expect(highlight.x).toBeGreaterThanOrEqual(run.x - 1);
    expect(highlight.x + highlight.width).toBeLessThanOrEqual(run.x + run.width + 1);
    if (process.env.VELLUM_EVIDENCE && info.project.name === "wc-chromium" && name.endsWith("docx"))
      await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2384.png` });
  });
}

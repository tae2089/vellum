import { expect, type Page } from "@playwright/test";

export async function openSample(page: Page, file = "korean-sample", path = "/") {
  await page.setViewportSize({ width: 1620, height: 980 });
  await page.goto(path);
  const viewer = page.locator("vellum-viewer").first();
  await viewer.locator("#file-picker").setInputFiles(`tests/fixtures/${file}.pdf`);
  await expect(viewer.locator('.annotation-layer[data-page="0"]')).toBeVisible();
  return viewer;
}

export async function evidence(page: Page, issue: number) {
  if (process.env.VELLUM_EVIDENCE)
    await page.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/${issue}.png` });
}

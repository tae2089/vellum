import path from "node:path";
import { expect, test } from "@playwright/test";

const FIXTURE_PDF = path.resolve(process.cwd(), "tests/fixtures/korean-sample.pdf");

test("extracts Korean text layer and highlights/navigates search matches", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => {
    pageErrors.push(err.message);
  });

  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();

  await viewer.locator("#file-picker").setInputFiles(FIXTURE_PDF);
  await expect(viewer.locator("text=/ 2")).toBeVisible({ timeout: 15_000 });

  await expect(viewer.locator('.page-slot[data-page="0"] .text-layer span').first()).toContainText(
    "Vellum 한글 PDF 렌더링 테스트",
    { timeout: 15_000 },
  );

  await viewer.getByRole("button", { name: "Search" }).click();
  const input = viewer.locator(".search-input");
  await expect(input).toBeVisible();
  await input.fill("페이지");
  await input.press("Enter");

  await expect(viewer.locator(".search-count")).toContainText("1 / 3", { timeout: 15_000 });
  await expect(
    viewer.locator('.page-slot[data-page="0"] .search-hit.active').first(),
  ).toBeVisible();

  await viewer.locator(".search-bar").getByRole("button", { name: "Next" }).click();
  await expect(viewer.locator(".search-count")).toContainText("2 / 3");
  await expect(viewer.locator(".page-input")).toHaveValue("2");
  await expect(
    viewer.locator('.page-slot[data-page="1"] .search-hit.active').first(),
  ).toBeVisible();

  expect(pageErrors).toEqual([]);
});

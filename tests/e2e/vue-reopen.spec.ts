import path from "node:path";
import { expect, test } from "@playwright/test";

test("Vue demo reopens a PDF after closing the document", async ({ page }) => {
  await page.goto("http://localhost:5174/");
  const viewer = page.locator("#app vellum-viewer");
  const pdf = path.resolve("tests/fixtures/korean-sample.pdf");
  const openPdf = async () => {
    await viewer.locator("#file-picker").setInputFiles(pdf);
    await expect(viewer.locator('.page-slot[data-page="0"] .text-layer')).toContainText(
      "Vellum 한글",
      { timeout: 10_000 },
    );
    await expect(viewer.locator(".badge.ok")).toHaveText("SAB: ON");
  };

  await openPdf();
  await viewer.evaluate((host) =>
    (host as HTMLElement & { clearDocument(): void }).clearDocument(),
  );
  await expect(viewer.locator(".empty-state")).toBeVisible();
  await openPdf();
  await viewer.getByRole("button", { name: "Next", exact: true }).click();
  await expect(viewer.locator('.page-slot[data-page="1"] .text-layer')).toContainText("2페이지");
  await expect(viewer.locator(".page-input")).toHaveValue("2");
});

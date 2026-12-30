import { expect, test } from "@playwright/test";
import type { VellumEngine } from "@vellum-sdk/core";
import { drawNumbers } from "./format-fixture";

test("displays wider fraction denominators on an XLSX page #4235", async ({ page }) => {
  await drawNumbers(page, [
    { value: 1 / 1001, format: "# ????/????" },
    { value: 0.5, format: "# ?/??" },
    { value: 0.2, format: "# ??/16" },
  ]);
  const display = await page.locator("vellum-viewer").evaluate(async (el) => {
    const engine = (el as HTMLElement & { getEngine(): VellumEngine }).getEngine();
    return (await engine.getPageText(0)).fullText;
  });
  expect(display).toContain("1/1001");
  expect(display).toContain("1/2");
  expect(display).toContain("3/16");
});

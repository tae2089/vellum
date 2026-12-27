import { expect, test } from "@playwright/test";

for (const entry of ["index", "workspace"]) {
  test(`${entry} renders the Korean fixture`, async ({ page }, info) => {
    page.on("pageerror", (e) => console.error(e.message));
    await page.goto(`/${entry}.html`);
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
    if (info.project.name.split("-")[0] === "vue34")
      expect(await page.evaluate(() => Reflect.get(window, "fixture")?.version)).toMatch(
        /^3[.]4[.]/,
      );
    const viewer = page.locator("vellum-viewer").first();
    await viewer
      .locator("#file-picker")
      .setInputFiles("tests/fixtures/korean-sample.pdf", { timeout: 9500 });
    const first = viewer.locator('.page-slot[data-page="0"]');
    await expect(first.locator(".text-layer")).toContainText("Vellum 한글 PDF 렌더링 테스트");
    await expect(first.locator("canvas")).toBeInViewport();
    if (info.project.name === "angular22" && entry === "workspace")
      await page.screenshot({ path: ".cache/workspace-demo.png" });
  });
}

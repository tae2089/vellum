import path from "node:path";
import { expect, type Page, test } from "@playwright/test";

const FIXTURE_DOCX = path.resolve(process.cwd(), "tests/fixtures/rich-korean-sample.docx");
const FIXTURE_HWP = path.resolve(process.cwd(), "tests/fixtures/korean-sample.hwp");

const MOCK_MANIFEST = {
  fontList: [
    {
      id: "VellumCustomSans",
      family: "Vellum Custom Sans",
      file: "vellum-custom-sans.woff2",
      weight: "400",
    },
    {
      id: "UnusedFont",
      family: "Unused Font",
      file: "unused-font.woff2",
      weight: "400",
    },
  ],
  matchPatterns: [
    { match: "Malgun*Gothic*", target: "VellumCustomSans", type: "wildcard" },
    { match: "맑은*고딕*", target: "VellumCustomSans", type: "wildcard" },
    { match: "Calibri*", target: "VellumCustomSans", type: "wildcard" },
    { match: "함초롬*", target: "VellumCustomSans", type: "wildcard" },
  ],
  fallback: "VellumCustomSans",
};

async function countNonWhitePixels(page: Page, selector: string): Promise<number> {
  return page.evaluate((sel) => {
    const viewer = document.querySelector(sel);
    const canvas = viewer?.shadowRoot?.querySelector<HTMLCanvasElement>(
      '.page-slot[data-page="0"] canvas',
    );
    if (!canvas || canvas.width === 0 || canvas.height === 0) return 0;
    const ctx = canvas.getContext("2d");
    if (!ctx) return 0;
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let count = 0;
    for (let i = 0; i < data.length; i += 16) {
      if (data[i] < 245 || data[i + 1] < 245 || data[i + 2] < 245) count++;
    }
    return count;
  }, selector);
}

test("loads only matched custom webfonts from fonts.json for DOCX and HWP", async ({ page }) => {
  const pageErrors: string[] = [];
  const requestedPaths: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.route("**/custom-fonts/**", async (route) => {
    const url = new URL(route.request().url());
    requestedPaths.push(url.pathname);
    if (url.pathname.endsWith("/fonts.json")) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(MOCK_MANIFEST),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "font/woff2",
      body: Buffer.from("wOF2\x00\x01\x00\x00"),
    });
  });

  await page.goto("/");
  await page.waitForFunction(() => Boolean(customElements.get("vellum-viewer")));
  await page.evaluate(() => {
    const viewer = document.createElement("vellum-viewer");
    viewer.id = "custom-font-viewer";
    viewer.setAttribute("assets-path", "/vellum-assets");
    viewer.setAttribute("custom-font-url", "/custom-fonts");
    viewer.style.display = "block";
    viewer.style.height = "800px";
    document.body.innerHTML = "";
    document.body.appendChild(viewer);
  });

  const viewer = page.locator("#custom-font-viewer");
  await expect(viewer).toBeVisible();

  // DOCX triggers fonts.json + matched font on-demand
  await viewer.locator("#file-picker").setInputFiles(FIXTURE_DOCX);
  await expect(viewer.locator("text=/ 2")).toBeVisible({ timeout: 15_000 });
  await expect
    .poll(async () => countNonWhitePixels(page, "#custom-font-viewer"), { timeout: 15_000 })
    .toBeGreaterThan(50);

  // HWP reuses cached manifest/font and renders SVG with @font-face injection safely
  await viewer.locator("#file-picker").setInputFiles(FIXTURE_HWP);
  await expect(viewer.locator("text=/ 1")).toBeVisible({ timeout: 15_000 });
  await expect
    .poll(async () => countNonWhitePixels(page, "#custom-font-viewer"), { timeout: 15_000 })
    .toBeGreaterThan(50);

  expect(requestedPaths).toContain("/custom-fonts/fonts.json");
  expect(requestedPaths).toContain("/custom-fonts/vellum-custom-sans.woff2");
  expect(requestedPaths.filter((p) => p.endsWith("/fonts.json"))).toHaveLength(1);
  expect(requestedPaths).not.toContain("/custom-fonts/unused-font.woff2");
  expect(pageErrors).toEqual([]);
});

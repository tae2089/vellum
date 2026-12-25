import path from "node:path";
import { expect, type Page, test } from "@playwright/test";

const FIXTURE_HWP = path.resolve(process.cwd(), "tests/fixtures/korean-sample.hwp");

async function countNonWhitePixels(page: Page, pageIndex: number): Promise<number> {
  return page.evaluate((idx) => {
    const viewer = document.querySelector("vellum-viewer");
    const canvas = viewer?.shadowRoot?.querySelector<HTMLCanvasElement>(
      `.page-slot[data-page="${idx}"] canvas`,
    );
    if (!canvas || canvas.width === 0 || canvas.height === 0) {
      return 0;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return 0;
    }
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let nonWhite = 0;
    for (let i = 0; i < data.length; i += 16) {
      if (data[i] < 245 || data[i + 1] < 245 || data[i + 2] < 245) {
        nonWhite++;
      }
    }
    return nonWhite;
  }, pageIndex);
}

test("renders binary HWP 5.0 via @rhwp/core Worker with text layer, search, zoom, and rotate", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => {
    pageErrors.push(err.message);
  });

  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();

  await viewer.locator("#file-picker").setInputFiles(FIXTURE_HWP);
  await expect(viewer.locator("text=/ 1")).toBeVisible({ timeout: 20_000 });

  await expect
    .poll(async () => countNonWhitePixels(page, 0), { timeout: 20_000 })
    .toBeGreaterThan(20);

  const textLayer = viewer.locator('.page-slot[data-page="0"] .text-layer');
  await expect(textLayer).toContainText("Vellum", { timeout: 20_000 });
  await expect(textLayer).toContainText("한글", { timeout: 20_000 });
  await expect(textLayer).toContainText("HWP 5.0", { timeout: 20_000 });
  await expect(textLayer).toContainText("테스트", { timeout: 20_000 });

  await viewer.getByRole("button", { name: "Search" }).click();
  const input = viewer.locator(".search-input");
  await expect(input).toBeVisible();
  await input.fill("Vellum");
  await input.press("Enter");

  await expect(viewer.locator(".search-count")).toContainText("1 / 1", { timeout: 15_000 });
  await expect(
    viewer.locator('.page-slot[data-page="0"] .search-hit.active').first(),
  ).toBeVisible();

  const initialWidth = await viewer
    .locator('.page-slot[data-page="0"] canvas')
    .evaluate((el) => (el as HTMLCanvasElement).width);

  await viewer.getByRole("button", { name: "Zoom in", exact: true }).click();
  await expect
    .poll(async () =>
      viewer
        .locator('.page-slot[data-page="0"] canvas')
        .evaluate((el) => (el as HTMLCanvasElement).width),
    )
    .toBeGreaterThan(initialWidth);

  await viewer.getByRole("button", { name: "Rotate", exact: true }).click();
  await expect
    .poll(async () =>
      viewer.locator('.page-slot[data-page="0"]').evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return rect.width > rect.height;
      }),
    )
    .toBe(true);

  expect(pageErrors).toEqual([]);
});

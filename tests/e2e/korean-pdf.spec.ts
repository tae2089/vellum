import path from "node:path";
import { expect, type Page, test } from "@playwright/test";

const FIXTURE_PDF = path.resolve(process.cwd(), "tests/fixtures/korean-sample.pdf");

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

test("renders Korean PDF via Dual-WASM Worker and supports zoom, rotate, and paging", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => {
    pageErrors.push(err.message);
  });

  await page.goto("/");

  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();
  await expect(viewer.locator(".badge.ok")).toHaveText("SAB: ON");

  await viewer.locator("#file-picker").setInputFiles(FIXTURE_PDF);
  await expect(viewer.locator("text=/ 2")).toBeVisible({ timeout: 15_000 });

  await expect
    .poll(async () => countNonWhitePixels(page, 0), { timeout: 15_000 })
    .toBeGreaterThan(20);

  const initialWidth = await viewer
    .locator('.page-slot[data-page="0"] canvas')
    .evaluate((el) => (el as HTMLCanvasElement).width);

  await viewer.getByRole("button", { name: "Zoom in", exact: true }).click();
  await expect(viewer.locator("text=125%")).toBeVisible();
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

  await viewer.getByRole("button", { name: "Next" }).click();
  await expect(viewer.locator(".page-input")).toHaveValue("2");
  await expect
    .poll(async () => countNonWhitePixels(page, 1), { timeout: 15_000 })
    .toBeGreaterThan(20);

  expect(pageErrors).toEqual([]);
});

test("view rotation keeps the thumbnail bitmap and displayed proportions aligned (#1375)", async ({
  page,
}) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await viewer.locator("#file-picker").setInputFiles(FIXTURE_PDF);
  const thumb = viewer.locator('.thumb-canvas[data-page="0"]');
  await expect(thumb).toHaveAttribute("data-rendered-page", "0", { timeout: 15_000 });
  const rotate = viewer.getByRole("button", { name: "Rotate", exact: true });

  // The portrait fixture fits at 140 × 198. Its rotated width is capped at 160.
  for (const angle of [0, 90, 180, 270]) {
    if (angle !== 0) await rotate.click();
    const expected = angle % 180 === 0 ? [140, 198] : [160, 113];
    await expect
      .poll(() =>
        thumb.evaluate((el: HTMLCanvasElement) => {
          const rect = el.getBoundingClientRect();
          return { bitmap: [el.width, el.height], display: [rect.width, rect.height] };
        }),
      )
      .toEqual({ bitmap: expected, display: expected });
  }
});

test("page input restores invalid entries and clamps out-of-range integers (#1265, #1082)", async ({
  page,
}) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await viewer.locator("#file-picker").setInputFiles(FIXTURE_PDF);
  await expect(viewer.locator("text=/ 2")).toBeVisible({ timeout: 15_000 });

  const input = viewer.locator(".page-input");
  async function commit(value: string, expected: string, key: "Enter" | "Tab" = "Tab") {
    await input.fill(value);
    await input.press(key);
    await expect(input).toHaveValue(expected);
    await expect(viewer.locator(".thumb-item.active")).toHaveAttribute(
      "data-thumb-page",
      String(Number(expected) - 1),
    );
  }

  await commit("0", "1");
  await commit("", "1");
  await commit("1.5", "1");
  await commit("2", "2");
  await expect(viewer.getByRole("button", { name: "Next", exact: true })).toBeDisabled();
  for (const key of ["Enter", "Tab"] as const) {
    await commit("", "2", key);
    await commit("1.5", "2", key);
  }
  await commit("0", "1", "Enter");
  await commit("99", "2", "Enter");
  await commit("99", "2");
  await commit("1", "1");
  await expect(viewer.getByRole("button", { name: "Prev", exact: true })).toBeDisabled();
});

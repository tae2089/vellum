import path from "node:path";
import { expect, type Page, test } from "@playwright/test";

const FIXTURE_DOCX = path.resolve(process.cwd(), "tests/fixtures/rich-korean-sample.docx");

async function countNonWhitePixels(page: Page, pageIndex: number): Promise<number> {
  return page.evaluate((idx) => {
    const viewer = document.querySelector("vellum-viewer");
    const canvas = viewer?.shadowRoot?.querySelector<HTMLCanvasElement>(
      `.page-slot[data-page="${idx}"] canvas`,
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
  }, pageIndex);
}

test("renders rich Korean DOCX with styles, tables, image, outline, links, comments, and regex search", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();

  await viewer.locator("#file-picker").setInputFiles(FIXTURE_DOCX);
  await expect(viewer.locator("text=/ 2")).toBeVisible({ timeout: 15_000 });

  await expect
    .poll(async () => countNonWhitePixels(page, 0), { timeout: 15_000 })
    .toBeGreaterThan(50);

  const textLayer0 = viewer.locator('.page-slot[data-page="0"] .text-layer');
  await expect(textLayer0).toContainText("Vellum DOCX 기술 보고서", { timeout: 15_000 });
  await expect(textLayer0).toContainText("병합 헤더");

  const link = viewer.locator(
    '.page-slot[data-page="0"] .link-layer a[href="https://github.com/tae2089/vellum"]',
  );
  // The link may go on in the next line, where it gets a box of its own.
  await expect(link.first()).toBeVisible({ timeout: 15_000 });

  const commentNote = viewer.locator('.page-slot[data-page="0"] .annot-note').first();
  await expect(commentNote).toBeVisible({ timeout: 15_000 });

  await viewer.getByRole("tab", { name: "Outline" }).click();
  const page2Heading = viewer.locator(".outline-btn", { hasText: "2. 두 번째 페이지 상세 검증" });
  await expect(page2Heading).toBeVisible();
  await page2Heading.click();
  await expect(viewer.locator(".page-input")).toHaveValue("2");
  await expect
    .poll(async () => countNonWhitePixels(page, 1), { timeout: 15_000 })
    .toBeGreaterThan(20);

  await viewer.getByRole("button", { name: "Search" }).click();
  await viewer.locator('button[data-action="toggle-regex"]').click();
  await viewer.locator(".search-input").fill("\\d{4}-\\d{2}-\\d{2}");
  await viewer.locator(".search-bar").getByRole("button", { name: "Search" }).click();
  await expect(viewer.locator(".search-count")).toContainText("1 / 1", { timeout: 10_000 });

  expect(pageErrors).toEqual([]);
});

import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { mountWorkspace } from "./mount-workspace";

const PDF_FIXTURE = path.resolve(process.cwd(), "tests/fixtures/korean-sample.pdf");
const DOCX_FIXTURE = path.resolve(process.cwd(), "tests/fixtures/rich-korean-sample.docx");

async function countPaneNonWhitePixels(page: Page, pane: "primary" | "secondary"): Promise<number> {
  return page.evaluate((targetPane) => {
    const ws = document.querySelector("vellum-workspace");
    const viewer = ws?.shadowRoot?.querySelector(`vellum-viewer[data-pane="${targetPane}"]`);
    const canvas = viewer?.shadowRoot?.querySelector<HTMLCanvasElement>(
      '.page-slot[data-page="0"] canvas',
    );
    if (!canvas || canvas.width === 0 || canvas.height === 0) return 0;
    const ctx = canvas.getContext("2d");
    if (!ctx) return 0;
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let count = 0;
    for (let i = 0; i < data.length; i += 16) {
      if (data[i + 3] && Math.min(data[i], data[i + 1], data[i + 2]) < 245) count++;
    }
    return count;
  }, pane);
}

test("mounts vellum-workspace, adds tabs, toggles Split View, and renders PDF + DOCX side-by-side", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  const ws = await mountWorkspace(page);
  await expect(ws).toBeVisible();

  await ws.locator('button[data-action="add-tab"]').click();
  await expect(ws.locator('.tab-bar [role="tab"]')).toHaveCount(2);

  await ws.locator('button[data-action="toggle-split"]').click();
  const primary = ws.locator('vellum-viewer[data-pane="primary"]');
  const secondary = ws.locator('vellum-viewer[data-pane="secondary"]');
  await expect(primary).toBeVisible();
  await expect(secondary).toBeVisible();

  await primary.locator("#file-picker").setInputFiles(PDF_FIXTURE);
  await secondary.locator("#file-picker").setInputFiles(DOCX_FIXTURE);

  // Empty transparent canvases can look non-white while the workers are still loading.
  await expect(primary.locator(".text-layer").first()).toContainText("Vellum 한글");
  await expect(secondary.locator(".text-layer").first()).toContainText("Vellum DOCX 기술 보고서");
  await expect(page.locator("vite-error-overlay")).toHaveCount(0);
  await expect
    .poll(async () => countPaneNonWhitePixels(page, "primary"), { timeout: 15_000 })
    .toBeGreaterThan(50);
  await expect
    .poll(async () => countPaneNonWhitePixels(page, "secondary"), { timeout: 15_000 })
    .toBeGreaterThan(50);

  // A changing page number alone cannot prove that the pane can scroll.
  await secondary.getByRole("button", { name: "Next", exact: true }).click();
  await expect(secondary.locator(".page-input")).toHaveValue("2");
  await expect(secondary.locator('.page-slot[data-page="1"] canvas')).toBeInViewport({
    ratio: 0.25,
  });
  await expect(
    secondary
      .locator('.page-slot[data-page="1"] .text-layer')
      .getByText("두 번째 페이지 상세 검증"),
  ).toBeInViewport();
  await expect(primary.locator(".page-input")).toHaveValue("1");
  await expect(primary.locator('.page-slot[data-page="0"] canvas')).toBeInViewport();
  expect(pageErrors).toEqual([]);
});

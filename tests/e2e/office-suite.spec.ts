import path from "node:path";
import { expect, type Page, test } from "@playwright/test";

const XLSX_FIXTURE = path.resolve(process.cwd(), "tests/fixtures/korean-sample.xlsx");
const PPTX_FIXTURE = path.resolve(process.cwd(), "tests/fixtures/korean-sample.pptx");
const DOCX_FIXTURE = path.resolve(process.cwd(), "tests/fixtures/rich-korean-sample.docx");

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

test("renders XLSX, PPTX, and exports DOCX to reloadable PDF", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();

  // 1. XLSX multi-sheet rendering, outline tab jump, and regex search
  await viewer.locator("#file-picker").setInputFiles(XLSX_FIXTURE);
  await expect(viewer.locator("text=/ 2")).toBeVisible({ timeout: 15_000 });
  await expect
    .poll(async () => countNonWhitePixels(page, 0), { timeout: 15_000 })
    .toBeGreaterThan(50);
  await viewer.getByRole("tab", { name: "Outline" }).click();
  await viewer.locator(".outline-btn", { hasText: "분기 상세" }).click();
  await expect(viewer.locator(".page-input")).toHaveValue("2");
  await expect(viewer.locator('.page-slot[data-page="1"] .text-layer')).toContainText(
    "상세 검증 코드 2026-12",
    { timeout: 10_000 },
  );

  // 2. PPTX multi-slide rendering, outline jump, and Korean search
  await viewer.locator("#file-picker").setInputFiles(PPTX_FIXTURE);
  await expect(viewer.locator("text=/ 2")).toBeVisible({ timeout: 15_000 });
  await expect
    .poll(async () => countNonWhitePixels(page, 0), { timeout: 15_000 })
    .toBeGreaterThan(50);
  await viewer.locator(".outline-btn", { hasText: "2장 오피스 지원 요약" }).click();
  await expect(viewer.locator(".page-input")).toHaveValue("2");
  await viewer.getByRole("button", { name: "Search" }).click();
  await viewer.locator(".search-input").fill("완료 2026-12");
  await viewer.locator(".search-bar").getByRole("button", { name: "Search" }).click();
  await expect(viewer.locator(".search-count")).toContainText("1 / 1", { timeout: 10_000 });

  // 3. DOCX -> PDF export produces reloadable %PDF-1.4 binary
  await viewer.locator("#file-picker").setInputFiles(DOCX_FIXTURE);
  await expect(viewer.locator('.page-slot[data-page="0"] .text-layer')).toContainText(
    "Vellum DOCX 기술 보고서",
    { timeout: 15_000 },
  );
  const headerAndReloadCount = await viewer.evaluate(async (el) => {
    const v = el as HTMLElement & {
      saveDocument: () => Promise<Uint8Array>;
      loadDocument: (src: Blob) => Promise<void>;
      getEngine: () => {
        getState: () => { document: { mimeType: string; pageCount: number } | null };
      };
    };
    const pdfBytes = await v.saveDocument();
    const header = new TextDecoder().decode(pdfBytes.slice(0, 8));
    await v.loadDocument(new File([pdfBytes], "converted.pdf", { type: "application/pdf" }));
    const doc = v.getEngine().getState().document;
    return { header, mimeType: doc?.mimeType, pageCount: doc?.pageCount };
  });
  expect(headerAndReloadCount.header).toBe("%PDF-1.4");
  expect(headerAndReloadCount.mimeType).toBe("application/pdf");
  expect(headerAndReloadCount.pageCount).toBe(2);

  expect(pageErrors).toEqual([]);
});

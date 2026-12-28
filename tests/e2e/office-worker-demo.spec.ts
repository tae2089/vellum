import path from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import { expectOfficeWasm, observeOfficeWasm } from "./office-worker-probe";
import { replaceDocument } from "./replace-document";

const DOCX = {
  file: "rich-korean-sample.docx",
  heading: "Vellum DOCX 기술 보고서",
  outline: "2. 두 번째 페이지 상세 검증",
  query: "2026-12-24",
};

const cases = [
  { ...DOCX, label: "DOCX" },
  {
    label: "XLSX",
    file: "korean-sample.xlsx",
    heading: "2026년 Vellum 매출 요약표",
    outline: "분기 상세",
    query: "상세 검증 코드 2026-12",
  },
  {
    label: "PPTX",
    file: "korean-sample.pptx",
    heading: "Vellum PPTX 발표 자료",
    outline: "2장 오피스 지원 요약",
    query: "완료 2026-12",
  },
  { ...DOCX, label: "DOCX after PDF", openPdfFirst: true },
];

async function expectRendered(slot: Locator, text: string) {
  await expect(slot.locator(".text-layer")).toContainText(text, { timeout: 15_000 });
  const canvas = slot.locator("canvas");
  await expect(canvas).toBeInViewport();
  // A visible canvas can still be blank while the worker result is being painted.
  await expect
    .poll(() =>
      canvas.evaluate((el) => {
        const surface = el as HTMLCanvasElement;
        const ctx = surface.getContext("2d");
        if (!ctx || !surface.width || !surface.height) return false;
        const { data } = ctx.getImageData(0, 0, surface.width, surface.height);
        let painted = 0;
        for (let i = 0; i < data.length; i += 16) {
          if (data[i + 3] && Math.min(data[i], data[i + 1], data[i + 2]) < 220) painted++;
          if (painted > 20) return true;
        }
        return false;
      }),
    )
    .toBe(true);
}

// Start with a fresh page per format so a cached worker cannot mask initialization errors.
for (const sample of cases) {
  test(`React dev demo opens, navigates and searches ${sample.label} (#1248)`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await observeOfficeWasm(page);
    await page.goto("/");
    const viewer = page.locator("vellum-viewer");
    await expect(viewer).toBeVisible();
    const first = viewer.locator('.page-slot[data-page="0"]');
    const second = viewer.locator('.page-slot[data-page="1"]');
    if (sample.openPdfFirst) {
      await replaceDocument(viewer, path.resolve("tests/fixtures/korean-sample.pdf"));
      await expectRendered(first, "Vellum 한글 PDF 렌더링 테스트");
    }
    await replaceDocument(viewer, path.resolve("tests/fixtures", sample.file));
    await expectRendered(first, sample.heading);
    await expectOfficeWasm(page);

    await viewer.getByRole("tab", { name: "Outline" }).click();
    await viewer.getByRole("tabpanel").getByRole("button", { name: sample.outline }).click();
    await expect(viewer.locator(".page-input")).toHaveValue("2");
    await expectRendered(second, sample.query);
    const search = { name: "Search", exact: true };
    await viewer.locator(".toolbar").getByRole("button", search).click();
    const bar = viewer.getByRole("search");
    await bar.getByRole("textbox").fill(sample.query);
    await bar.getByRole("button", search).click();
    await expect(bar.getByRole("status")).toHaveText("1 / 1");
    await expect(second.locator(".search-hit.active").first()).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test("Office Worker restarts cleanly across page reload for DOCX, XLSX, and PPTX (#3868)", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await observeOfficeWasm(page);
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();
  const first = viewer.locator('.page-slot[data-page="0"]');

  await replaceDocument(viewer, path.resolve("tests/fixtures/korean-sample.xlsx"));
  await expectRendered(first, "2026년 Vellum 매출 요약표");
  await expectOfficeWasm(page);

  await page.reload();
  await expect(viewer).toBeVisible();
  await replaceDocument(viewer, path.resolve("tests/fixtures/rich-korean-sample.docx"));
  await expectRendered(first, DOCX.heading);
  await expectOfficeWasm(page);

  await page.reload();
  await expect(viewer).toBeVisible();
  await replaceDocument(viewer, path.resolve("tests/fixtures/korean-sample.pptx"));
  await expectRendered(first, "Vellum PPTX 발표 자료");
  await expectOfficeWasm(page);

  expect(errors).toEqual([]);
});

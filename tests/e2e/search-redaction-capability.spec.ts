import path from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import { getMessages } from "../../packages/core/src/i18n.js";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { replaceDocument } from "./replace-document";

const pdf = { file: "korean-sample.pdf", heading: "Vellum 한글 PDF 렌더링 테스트" };
const samples = [
  {
    file: "rich-korean-sample.docx",
    heading: "Vellum DOCX 기술 보고서",
    locale: "ko",
    navigationQuery: "Vellum",
    secondHitPage: 0,
  },
  {
    file: "korean-sample.xlsx",
    heading: "2026년 Vellum 매출 요약표",
    locale: "en",
    navigationQuery: "2026",
    secondHitPage: 1,
  },
  {
    file: "korean-sample.pptx",
    heading: "Vellum PPTX 발표 자료",
    locale: "ko",
    navigationQuery: "PPTX",
    secondHitPage: 1,
  },
] as const;

function activeHit(viewer: Locator, page: number) {
  return viewer.locator(`.page-slot[data-page="${page}"] .search-hit.active`).first();
}

async function search(viewer: Locator, query: string) {
  const bar = viewer.getByRole("search");
  const input = bar.getByRole("textbox");
  await input.fill(query);
  await input.press("Enter");
  const status = bar.getByRole("status");
  await expect(status).toHaveText(/^1 \/ [1-9]\d*$/);
  await expect(activeHit(viewer, 0)).toBeVisible();
  return Number((await status.textContent())?.split("/")[1]);
}

async function loadAndSearch(viewer: Locator, sample: typeof pdf) {
  await replaceDocument(viewer, path.resolve("tests/fixtures", sample.file));
  await expect(viewer.locator('.page-slot[data-page="0"] .text-layer')).toContainText(
    sample.heading,
    { timeout: 15_000 },
  );
  const bar = viewer.getByRole("search");
  if (!(await bar.isVisible())) await viewer.locator('[data-action="toggle-search"]').click();
  await expect(bar.getByRole("textbox")).toHaveValue("");
  await expect(bar.locator('[data-action="redact-matches"]')).toBeDisabled();
  return search(viewer, "Vellum");
}

async function revision(viewer: Locator) {
  return viewer.evaluate(async (el) => {
    const engine = (el as VellumViewerElement).getEngine();
    await engine.getPendingEdits();
    return engine.getEditRevision();
  });
}

for (const sample of samples) {
  test(`bulk redaction follows the active document from PDF to ${sample.file} and back (#1613)`, async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.name));
    await page.goto("/");
    const viewer = page.locator("vellum-viewer");
    const viewerErrors = await viewer.evaluateHandle((el, locale) => {
      el.setAttribute("locale", locale);
      const codes: string[] = [];
      el.addEventListener("viewer-error", (event) =>
        codes.push((event as CustomEvent).detail.code),
      );
      return codes;
    }, sample.locale);
    const ui = getMessages(sample.locale).ui;
    const bar = viewer.getByRole("search");
    const redact = bar.locator('[data-action="redact-matches"]');
    const status = bar.getByRole("status");
    const dialog = viewer.locator('dialog[data-action="confirm-dialog"]');
    const next = bar.getByRole("button", { name: ui.next, exact: true });
    const prev = bar.getByRole("button", { name: ui.prev, exact: true });

    const pdfCount = await loadAndSearch(viewer, pdf);
    await expect(redact).toBeEnabled();

    const count = await loadAndSearch(viewer, sample);
    const original = await revision(viewer);
    await expect(redact).toBeVisible();
    await expect(redact).toBeDisabled();
    await expect(redact).toHaveJSProperty("disabled", true);
    await expect(next).toBeEnabled();
    await expect(prev).toBeEnabled();
    await redact.click({ force: true });
    // Also exercise the handler directly, bypassing native disabled-button behavior.
    await redact.dispatchEvent("click");
    await expect(dialog).toBeHidden();
    await expect(status).toHaveText(`1 / ${count}`);
    await expect(activeHit(viewer, 0)).toBeVisible();

    // The spreadsheet and slide deck only contain "Vellum" once.
    const total =
      sample.navigationQuery === "Vellum" ? count : await search(viewer, sample.navigationQuery);
    expect(total).toBeGreaterThan(1);
    await next.click();
    await expect(status).toHaveText(`2 / ${total}`);
    await expect(activeHit(viewer, sample.secondHitPage)).toBeVisible();
    await expect(redact).toBeDisabled();
    await prev.click();
    await expect(status).toHaveText(`1 / ${total}`);
    await expect(activeHit(viewer, 0)).toBeVisible();
    await expect(redact).toBeDisabled();
    expect(await revision(viewer)).toBe(original);
    expect(await viewerErrors.jsonValue()).toEqual([]);

    expect(await loadAndSearch(viewer, pdf)).toBe(pdfCount);
    const beforeCancel = await revision(viewer);
    await expect(redact).toBeEnabled();
    await redact.click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAccessibleName(ui.bulkRedactionConfirmTitle);
    await dialog.locator('[data-action="cancel"]').click();
    await expect(dialog).toBeHidden();
    await expect(redact).toBeFocused();
    await expect(status).toHaveText(`1 / ${pdfCount}`);
    await expect(activeHit(viewer, 0)).toBeVisible();
    expect(await revision(viewer)).toBe(beforeCancel);
    expect(await viewerErrors.jsonValue()).toEqual([]);
    expect(pageErrors).toEqual([]);
    await viewerErrors.dispose();
  });
}

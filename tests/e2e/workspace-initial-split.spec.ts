import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { VellumWorkspaceElement } from "../../packages/ui/src/components/vellum-workspace.js";
import { mountWorkspace } from "./mount-workspace";
import { replaceDocument } from "./replace-document";

const PDF = path.resolve("tests/fixtures/korean-sample.pdf");
const DOCX = path.resolve("tests/fixtures/rich-korean-sample.docx");

async function expectPdf(pane: Locator) {
  const first = pane.locator('.page-slot[data-page="0"]');
  await expect(first.locator(".text-layer")).toContainText("Vellum 한글 PDF 렌더링 테스트", {
    timeout: 15_000,
  });
  await expect(first.locator("canvas")).toBeInViewport();
  await expect(pane.locator(".page-input + span")).toHaveText("/ 2");
}

async function expectEmpty(pane: Locator) {
  await expect(pane.locator(".empty-state")).toBeVisible();
  await expect(pane.locator(".page-slot")).toHaveCount(0);
}

async function mergePdf(pane: Locator) {
  await pane.locator("#merge-picker").setInputFiles(PDF);
  await expect(pane.locator(".page-input + span")).toHaveText("/ 4", { timeout: 15_000 });
}

async function expectMergedPdf(pane: Locator) {
  await expect(pane.locator(".page-input + span")).toHaveText("/ 4", { timeout: 15_000 });
  const input = pane.locator(".page-input");
  await input.fill("4");
  await input.press("Enter");
  await expect(pane.locator('.page-slot[data-page="3"] .text-layer')).toContainText("2페이지");
  await expect(input).toHaveValue("4");
}

async function openSplitPdf(page: Page) {
  const ws = await mountWorkspace(page, { splitMode: true });
  const button = ws.locator('button[data-action="toggle-split"]');
  const primary = ws.locator('vellum-viewer[data-pane="primary"]');
  const secondary = ws.locator('vellum-viewer[data-pane="secondary"]');

  async function expectSplit(open: boolean) {
    await expect(ws).toHaveJSProperty("splitMode", open);
    await expect(button).toHaveAttribute("aria-pressed", String(open));
    await expect(ws.locator(".panes.split")).toHaveCount(open ? 1 : 0);
    await expect(primary).toBeVisible();
    if (open) {
      await expect(ws).toHaveAttribute("split-mode");
      await expect(button).toHaveClass(/\bactive\b/);
      await expect(secondary).toBeVisible();
    } else {
      await expect(ws).not.toHaveAttribute("split-mode");
      await expect(button).not.toHaveClass(/\bactive\b/);
      await expect(secondary).toHaveCount(0);
    }
  }

  await expectSplit(true);
  // Only the primary pane receives a file. The same tab should populate both viewers.
  await primary.locator("#file-picker").setInputFiles(PDF);
  await expectPdf(primary);
  await expectPdf(secondary);
  return { ws, primary, secondary, button, expectSplit };
}

test("initial split mirrors a file opened in the primary pane and closes in one click (#1370)", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const { ws, primary, secondary, button, expectSplit } = await openSplitPdf(page);
  await button.click();
  await expectSplit(false);
  await expectPdf(primary);

  for (const control of ["splitMode", "split-mode", "toggleSplitView"] as const) {
    await test.step(`open and close the loaded workspace via ${control}`, async () => {
      for (const open of [true, false]) {
        const result = await ws.evaluate(
          (el, { control, open }) => {
            const workspace = el as VellumWorkspaceElement;
            if (control === "toggleSplitView") return workspace.toggleSplitView();
            if (control === "splitMode") workspace.splitMode = open;
            else workspace.toggleAttribute("split-mode", open);
          },
          { control, open },
        );
        if (control === "toggleSplitView") expect(result).toBe(open);
        await expectSplit(open);
        await expectPdf(primary);
        if (open) await expectPdf(secondary);
      }
    });
  }
  expect(errors).toEqual([]);
});

test("closing the split preserves a replacement document in the primary pane (#1370)", async ({
  page,
}) => {
  const { primary, button, expectSplit } = await openSplitPdf(page);
  await replaceDocument(primary, DOCX);
  const title = primary.locator('.page-slot[data-page="0"] .text-layer');
  await expect(title).toContainText("Vellum DOCX 기술 보고서");
  await button.click();
  await expectSplit(false);
  await expect(title).toContainText("Vellum DOCX 기술 보고서");
  await primary.getByRole("button", { name: "Next", exact: true }).click();
  await expect(primary.locator('.page-slot[data-page="1"] .text-layer')).toContainText(
    "두 번째 페이지 상세 검증",
  );
});

test("closing the split preserves pages merged into the primary PDF (#1370)", async ({ page }) => {
  const { primary, button, expectSplit } = await openSplitPdf(page);
  await mergePdf(primary);
  await button.click();
  await expectSplit(false);
  await expectMergedPdf(primary);
});

test("adding a tab keeps the original tab selected and displayed in the secondary pane (#1370)", async ({
  page,
}) => {
  const { ws, primary, secondary, expectSplit } = await openSplitPdf(page);
  const selection = ws.getByRole("combobox", { name: "Secondary pane tab" });
  const original = await selection.inputValue();
  await ws.locator('button[data-action="add-tab"]').click();
  await expectSplit(true);
  await expectEmpty(primary);
  const active = ws.locator('.tab-bar [role="tab"][aria-selected="true"]');
  await expect(active.locator("span")).toHaveText("Document 2");
  await expect(ws.locator('[data-pane-wrap="primary"] .pane-header')).toHaveText(
    "Primary: Document 2",
  );
  await expect(selection).toHaveValue(original);
  await expect(selection.locator("option:checked")).toHaveText("Document 1");
  await expectPdf(secondary);

  await replaceDocument(primary, DOCX);
  await expect(primary.locator(".text-layer").first()).toContainText("Vellum DOCX 기술 보고서");
  await expectPdf(secondary);
  await expect(selection).toHaveValue(original);
  const ids = await ws.evaluate((el) => {
    const workspace = el as VellumWorkspaceElement;
    return [workspace.getActiveTabId(), workspace.getSecondaryTabId()];
  });
  expect(ids).toEqual([await active.getAttribute("data-tab-id"), original]);
});

test("closing the split from a blank tab preserves the primary merge on the original tab (#1370)", async ({
  page,
}) => {
  const { ws, primary, button, expectSplit } = await openSplitPdf(page);
  await mergePdf(primary);
  await ws.locator('button[data-action="add-tab"]').click();
  await expectEmpty(primary);
  await button.click();
  await expectSplit(false);
  await expectEmpty(primary);
  await ws.locator(".tab-bar").getByText("Document 1", { exact: true }).click();
  await expectMergedPdf(primary);
});

test("switching the secondary pane to a blank tab and back preserves its merge (#1370)", async ({
  page,
}) => {
  const { ws, primary, secondary } = await openSplitPdf(page);
  const selection = ws.getByRole("combobox", { name: "Secondary pane tab" });
  await ws.locator('button[data-action="add-tab"]').click();
  await expectEmpty(primary);
  await expect(selection.locator("option:checked")).toHaveText("Document 1");
  await expectPdf(secondary);
  await mergePdf(secondary);

  await selection.selectOption({ label: "Document 2" });
  await expectEmpty(secondary);
  await selection.selectOption({ label: "Document 1" });
  await expectMergedPdf(secondary);
  await expectEmpty(primary);
});

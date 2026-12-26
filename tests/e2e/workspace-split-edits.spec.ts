import { expect, type Locator, type Page, test } from "@playwright/test";
import type { VellumWorkspaceElement } from "../../packages/ui/src/components/vellum-workspace.js";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { buildTextPdf } from "../../scripts/perf-bench-fixtures.mjs";
import { confirmViewerAction } from "./confirm-viewer-action";
import { mountWorkspace } from "./mount-workspace";
import { replaceDocument } from "./replace-document";

type DocumentName = "A" | "B";

async function expectPages(pane: Locator, name: DocumentName, pages: number[]) {
  await expect(pane.locator(".page-input + span")).toHaveText(`/ ${pages.length}`);
  const first = pane.locator('.page-slot[data-page="0"]');
  await expect(first.locator(".text-layer")).toContainText(`tab-${name}-${pages[0]}`);
  await expect(first.locator("canvas")).toBeInViewport();

  // The two edited copies can have identical page counts. Check every page's
  // original marker in order, including pages outside the rendered viewport.
  const texts = await pane.evaluate(async (el) => {
    const engine = (el as VellumViewerElement).getEngine();
    const pages = engine.getState().document?.pages ?? [];
    return Promise.all(
      pages.map(async ({ pageIndex }) => (await engine.getPageText(pageIndex)).fullText),
    );
  });
  expect(texts).toEqual(pages.map((page) => expect.stringContaining(`tab-${name}-${page}`)));
}

async function openPdf(pane: Locator, name: DocumentName) {
  const pages = name === "A" ? [1, 2, 3] : [1, 2];
  // Equal-length replacements keep the synthetic PDF's xref offsets intact.
  const pdf = buildTextPdf(pages.length).toString("ascii").replaceAll("token-", `tab-${name}-`);
  await replaceDocument(pane, {
    name: `${name}.pdf`,
    mimeType: "application/pdf",
    buffer: Buffer.from(pdf, "ascii"),
  });
  await expectPages(pane, name, pages);
}

async function deletePage(pane: Locator, page: number) {
  await pane.locator(`[data-thumb-page="${page - 1}"] [data-page-action="delete"]`).click();
  await confirmViewerAction(pane);
}

async function openSplit(page: Page, withSecondTab = false) {
  const ws = await mountWorkspace(page);
  const primary = ws.locator('vellum-viewer[data-pane="primary"]');
  const secondary = ws.locator('vellum-viewer[data-pane="secondary"]');
  const tabs = ws.locator('.tab-bar [role="tab"]');
  const split = ws.locator('button[data-action="toggle-split"]');
  const selection = ws.getByRole("combobox", { name: "Secondary pane tab" });
  await openPdf(primary, "A");
  if (withSecondTab) {
    await ws.locator('button[data-action="add-tab"]').click();
    await expect(primary.locator(".empty-state")).toBeVisible();
    await openPdf(primary, "B");
    await tabs.first().click();
    await expectPages(primary, "A", [1, 2, 3]);
  }
  await split.click();
  await expect(split).toHaveAttribute("aria-pressed", "true");
  if (withSecondTab) {
    await expectPages(secondary, "B", [1, 2]);
  } else {
    await expectPages(secondary, "A", [1, 2, 3]);
  }
  return { primary, secondary, tabs, split, selection };
}

test("closing an unchanged split copy keeps the primary page deletion (#1359)", async ({
  page,
}) => {
  const { primary, secondary, tabs, split } = await openSplit(page);
  await deletePage(primary, 1);
  await expectPages(primary, "A", [2, 3]);
  await split.click();
  await expect(secondary).toHaveCount(0);
  await expect(tabs).toHaveCount(1);
  await expectPages(primary, "A", [2, 3]);
  await split.click();
  await expectPages(secondary, "A", [2, 3]);
});

test("changing the secondary tab keeps the primary page deletion (#1359)", async ({ page }) => {
  const { primary, secondary, tabs, selection } = await openSplit(page, true);
  await selection.selectOption({ label: "Document 1" });
  await expectPages(secondary, "A", [1, 2, 3]);
  await deletePage(primary, 1);
  await expectPages(primary, "A", [2, 3]);
  await selection.selectOption({ label: "Document 2" });
  await expectPages(secondary, "B", [1, 2]);
  await expectPages(primary, "A", [2, 3]);
  await expect(tabs).toHaveCount(2);
});

test("selecting a tab edited only in the secondary pane shows the edited PDF in both panes (#1359)", async ({
  page,
}) => {
  const { primary, secondary, tabs } = await openSplit(page, true);
  await deletePage(secondary, 1);
  await expectPages(secondary, "B", [2]);
  await expectPages(primary, "A", [1, 2, 3]);
  await tabs.nth(1).click();
  await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
  await expectPages(primary, "B", [2]);
  await expectPages(secondary, "B", [2]);
  await expect(tabs).toHaveCount(2);
});

test("conflicting deletions keep the primary PDF in its tab and the secondary copy in a new tab (#1359)", async ({
  page,
}) => {
  const { primary, secondary, tabs, split } = await openSplit(page);
  const originalId = await tabs.first().getAttribute("data-tab-id");
  if (!originalId) throw new Error("Missing original tab ID");
  await deletePage(primary, 1);
  await expectPages(primary, "A", [2, 3]);
  await deletePage(secondary, 2);
  await expectPages(secondary, "A", [1, 3]);
  await split.click();
  await expect(secondary).toHaveCount(0);
  await expect(tabs).toHaveCount(2);
  const original = tabs.and(page.locator(`[data-tab-id="${originalId}"]`));
  const copy = tabs.and(page.locator(`[data-tab-id]:not([data-tab-id="${originalId}"])`));
  await expect(original).toHaveAttribute("aria-selected", "true");
  await expectPages(primary, "A", [2, 3]);
  await copy.click();
  await expect(copy).toHaveAttribute("aria-selected", "true");
  await expectPages(primary, "A", [1, 3]);
  await original.click();
  await expectPages(primary, "A", [2, 3]);
});

test("a failed handoff of secondary edits leaves both original panes ready for retry (#1359)", async ({
  page,
}) => {
  const { primary, secondary, tabs, split } = await openSplit(page, true);
  await deletePage(secondary, 1);
  await expectPages(secondary, "B", [2]);
  await secondary.evaluate((el) => {
    const viewer = el as VellumViewerElement;
    const original = viewer.saveDocument;
    viewer.saveDocument = async () => {
      viewer.saveDocument = original;
      throw new Error("Simulated handoff failure");
    };
  });
  await tabs.nth(1).click();
  const notice = page.locator('.workspace-notice[data-reason="save"]');
  await expect(notice).toBeVisible();
  await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
  await expectPages(primary, "A", [1, 2, 3]);
  await expectPages(secondary, "B", [2]);
  await notice.locator("button").click();
  await split.click();
  await expect(secondary).toHaveCount(0);
  await tabs.nth(1).click();
  await expectPages(primary, "B", [2]);
  await expect(tabs).toHaveCount(2);
});

test("closing the split in the same task as a secondary page deletion waits for the worker (#1359)", async ({
  page,
}) => {
  const { primary, secondary, tabs } = await openSplit(page);
  await page.locator("vellum-workspace").evaluate(async (el) => {
    const ws = el as VellumWorkspaceElement;
    const viewer = ws.getViewerElement("secondary");
    if (!viewer) throw new Error("Missing secondary viewer");
    const deletion = viewer.getEngine().deletePage(0);
    ws.splitMode = false;
    await deletion;
  });
  await expect(secondary).toHaveCount(0);
  await expectPages(primary, "A", [2, 3]);
  await expect(tabs).toHaveCount(1);
});

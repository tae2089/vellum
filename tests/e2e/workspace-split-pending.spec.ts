import { expect, type Locator, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { buildTextPdf } from "../../scripts/perf-bench-fixtures.mjs";
import { confirmViewerAction } from "./confirm-viewer-action";
import { mountWorkspace } from "./mount-workspace";
import { replaceDocument } from "./replace-document";

async function expectPdf(pane: Locator, count: number, firstPage: number) {
  await expect(pane.locator(".page-input + span")).toHaveText(`/ ${count}`);
  const first = pane.locator('.page-slot[data-page="0"]');
  await expect(first.locator(".text-layer")).toContainText(
    `Vellum Perf Page ${firstPage} token-${firstPage}`,
  );
  await expect(first.locator("canvas")).toBeInViewport();
}

test("primary edits survive leaving a tab while its first secondary copy is still restoring (#1359)", async ({
  page,
}) => {
  const ws = await mountWorkspace(page, { splitMode: true });
  const primary = ws.locator('vellum-viewer[data-pane="primary"]');
  const secondary = ws.locator('vellum-viewer[data-pane="secondary"]');
  const tabs = ws.locator('.tab-bar [role="tab"]');
  const originalId = await tabs.getAttribute("data-tab-id");
  if (!originalId) throw new Error("Missing original tab ID");
  await expect(secondary.locator(".empty-state")).toBeVisible();

  // Let the real Worker open the PDF and emit document-load. Hold only the
  // completion of the first secondary load, before the workspace binds its tab.
  const gate = await secondary.evaluateHandle((el) => {
    const viewer = el as VellumViewerElement;
    const load = viewer.loadDocument;
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const state = { waiting: false, release };
    viewer.loadDocument = async (source, options) => {
      viewer.loadDocument = load;
      await load.call(viewer, source, options);
      state.waiting = true;
      await wait;
    };
    return state;
  });

  try {
    await replaceDocument(primary, {
      name: "pending-split.pdf",
      mimeType: "application/pdf",
      buffer: buildTextPdf(2),
    });
    await expectPdf(primary, 2, 1);
    await expect.poll(() => gate.evaluate(({ waiting }) => waiting)).toBe(true);
    await expectPdf(secondary, 2, 1);
    await primary.locator('[data-thumb-page="0"] [data-page-action="delete"]').click();
    await confirmViewerAction(primary);
    await expectPdf(primary, 1, 2);
    await ws.locator('[data-action="add-tab"]').click();
    await expect(primary.locator(".empty-state")).toBeVisible();
    await expect(tabs).toHaveCount(2);
  } finally {
    await gate.evaluate(async ({ release }) => {
      release();
      await new Promise(requestAnimationFrame);
    });
    await gate.dispose();
  }

  const blankId = await ws.locator('.tab-bar [aria-selected="true"]').getAttribute("data-tab-id");
  if (!blankId || blankId === originalId) throw new Error("Missing blank tab ID");
  await expectPdf(secondary, 2, 1);
  await secondary.locator('[data-thumb-page="1"] [data-page-action="delete"]').click();
  await confirmViewerAction(secondary);
  await expectPdf(secondary, 1, 1);
  await ws.locator('[data-action="toggle-split"]').click();
  await expect(secondary).toHaveCount(0);
  await expect(tabs).toHaveCount(3);
  await expect(ws.locator(`[data-tab-id="${blankId}"]`)).toHaveAttribute("aria-selected", "true");
  await expect(primary.locator(".empty-state")).toBeVisible();

  // Both saved PDFs now have one page. Its text distinguishes the two edits.
  const original = ws.locator(`.tab-bar [data-tab-id="${originalId}"] span`);
  const copy = ws.locator(
    `.tab-bar [data-tab-id]:not([data-tab-id="${originalId}"]):not([data-tab-id="${blankId}"]) span`,
  );
  await original.click();
  await expectPdf(primary, 1, 2);
  await copy.click();
  await expectPdf(primary, 1, 1);
  await original.click();
  await expectPdf(primary, 1, 2);
});

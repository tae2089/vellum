import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { mountWorkspace } from "./mount-workspace";
import { replaceDocument } from "./replace-document";

const PDF = path.resolve("tests/fixtures/korean-sample.pdf");
test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });

async function expectTransform(pane: Locator, zoom: 1 | 2, rotation: 0 | 90) {
  // The fixture's MediaBox is 595.91998 × 842.88 points. At DPR 1 the backing
  // bitmap and both CSS boxes must agree, including after a tab is restored.
  const [w, h] = rotation === 90 ? [842.88, 595.91998] : [595.91998, 842.88];
  const width = Math.round(w * zoom);
  const height = Math.round(h * zoom);
  await expect(async () => {
    const frame = await pane.evaluate((el) => {
      const { zoom, rotation } = (el as VellumViewerElement).getEngine().getState();
      const slot = el.shadowRoot?.querySelector('.page-slot[data-page="0"]');
      const canvas = slot?.querySelector("canvas");
      if (!slot || !canvas?.width || !canvas.height) return null;
      const page = slot.getBoundingClientRect();
      const display = canvas.getBoundingClientRect();
      const pixels = canvas.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height).data;
      // Canvas dimensions change before the worker has painted the new bitmap.
      let ink = 0;
      if (pixels) {
        for (let i = 0; i < pixels.length && ink < 20; i += 32) {
          if (pixels[i + 3] && pixels[i] < 230) ink++;
        }
      }
      return {
        zoom,
        rotation,
        painted: ink >= 20,
        bitmap: [canvas.width, canvas.height],
        display: [display.width, display.height],
        slot: [page.width, page.height],
        offset: [display.left - page.left, display.top - page.top],
      };
    });
    if (!frame) throw new Error("Missing first-page canvas");
    expect(frame).toMatchObject({ zoom, rotation, painted: true });
    for (const box of [frame.bitmap, frame.display, frame.slot]) {
      expect(Math.abs(box[0] - width), JSON.stringify(frame)).toBeLessThanOrEqual(1);
      expect(Math.abs(box[1] - height), JSON.stringify(frame)).toBeLessThanOrEqual(1);
    }
    for (const offset of frame.offset) expect(Math.abs(offset)).toBeLessThanOrEqual(1);
  }).toPass({ timeout: 15_000 });
  await expect(
    pane.locator(".viewer-dock").getByText(`${zoom * 100}%`, { exact: true }),
  ).toBeVisible();
  await expect(pane.locator('.page-slot[data-page="0"] .text-layer')).toContainText(
    "Vellum 한글 PDF",
  );
}

async function openWorkspace(page: Page) {
  const ws = await mountWorkspace(page);
  const primary = ws.locator('vellum-viewer[data-pane="primary"]');
  const secondary = ws.locator('vellum-viewer[data-pane="secondary"]');
  const split = ws.locator('button[data-action="toggle-split"]');
  await replaceDocument(primary, PDF);
  await expectTransform(primary, 1, 0);
  return { ws, primary, secondary, split };
}

test("a direct engine zoom repaints the already rendered page (#1633)", async ({ page }) => {
  const { primary } = await openWorkspace(page);
  await primary.evaluate((el) => (el as VellumViewerElement).getEngine().setZoom(2));
  await expectTransform(primary, 2, 0);
});

test("a direct engine rotation repaints the page and its split copy (#1633)", async ({ page }) => {
  const { primary, secondary, split } = await openWorkspace(page);
  await primary.evaluate((el) => (el as VellumViewerElement).getEngine().rotateClockwise());
  await expectTransform(primary, 1, 90);
  await split.click();
  await expectTransform(secondary, 1, 90);
  await expectTransform(primary, 1, 90);
  await split.click();
  await expect(secondary).toHaveCount(0);
  await expectTransform(primary, 1, 90);
});

test("tab and split changes restore independent zoom and rotation on each canvas (#1633)", async ({
  page,
}) => {
  const { ws, primary, secondary, split } = await openWorkspace(page);
  await primary.evaluate((el) => {
    const engine = (el as VellumViewerElement).getEngine();
    engine.setZoom(2);
    engine.rotateClockwise();
  });
  await expectTransform(primary, 2, 90);

  await ws.locator('button[data-action="add-tab"]').click();
  await expect(primary.locator(".empty-state")).toBeVisible();
  await replaceDocument(primary, PDF);
  await primary.evaluate((el) => (el as VellumViewerElement).getEngine().setZoom(1));
  await expectTransform(primary, 1, 0);

  const tabs = ws.locator(".tab-bar");
  const a = tabs.getByText("Document 1", { exact: true });
  const b = tabs.getByText("Document 2", { exact: true });
  await a.click();
  await expectTransform(primary, 2, 90);
  await b.click();
  await expectTransform(primary, 1, 0);
  await a.click();
  await expectTransform(primary, 2, 90);

  await split.click();
  const selection = ws.getByRole("combobox", { name: "Secondary pane tab" });
  await expect(selection.locator("option:checked")).toHaveText("Document 2");
  await expectTransform(secondary, 1, 0);
  await expectTransform(primary, 2, 90);
  await selection.selectOption({ label: "Document 1" });
  await expectTransform(secondary, 2, 90);
  await expectTransform(primary, 2, 90);
  await split.click();
  await expect(secondary).toHaveCount(0);
  await expectTransform(primary, 2, 90);
});

test("a queued transform does not undo a newer page change (#1633)", async ({ page }) => {
  const { primary } = await openWorkspace(page);
  await primary.evaluate(async (el) => {
    const viewer = el as VellumViewerElement;
    viewer.getEngine().setZoom(2);
    await Promise.resolve();
    viewer.goToPage(2);
  });
  const slot = primary.locator('.page-slot[data-page="1"]');
  await expect(slot.locator("canvas")).toBeInViewport();
  await expect(slot.locator(".text-layer")).toContainText("2페이지");
  await expect(primary.locator(".page-input")).toHaveValue("2");
  expect(
    await primary.evaluate((el) => (el as VellumViewerElement).getEngine().getState().currentPage),
  ).toBe(2);
});

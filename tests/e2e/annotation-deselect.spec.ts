import { expect, type Locator, type Page, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { buildTextPdf } from "../../scripts/perf-bench-fixtures.mjs";
import { annotate } from "../more-menu";
import { replaceDocument } from "./replace-document";

const selected = (viewer: Locator) => viewer.locator(".annot-item.selected");
const actions = (viewer: Locator) => viewer.locator(".annot-actions");
const layer = (viewer: Locator) => viewer.locator('.annotation-layer[data-page="0"]');

async function boxOf(target: Locator) {
  const box = await target.boundingBox();
  if (!box) throw new Error("Nothing to press");
  return box;
}

/** A point of the first page, from 0 to 1. */
async function pagePoint(viewer: Locator, x: number, y: number) {
  const box = await boxOf(layer(viewer));
  return { x: box.x + box.width * x, y: box.y + box.height * y };
}

/** Between the edge of the view and the page. */
async function besidePage(viewer: Locator) {
  const view = await boxOf(viewer.locator(".viewport"));
  const box = await boxOf(layer(viewer));
  expect(box.x - view.x).toBeGreaterThan(4);
  return { x: (view.x + box.x) / 2, y: box.y + box.height * 0.3 };
}

/** A page with one rectangle on it, which is selected. */
async function open(page: Page) {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, {
    name: "deselect.pdf",
    mimeType: "application/pdf",
    buffer: buildTextPdf(3),
  });
  await annotate(viewer);
  await viewer.locator('button[data-tool="rectangle"]').click();
  const from = await pagePoint(viewer, 0.3, 0.3);
  const to = await pagePoint(viewer, 0.6, 0.4);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
  await viewer.locator(".annot-item").click();
  await expect(selected(viewer)).toHaveCount(1);
  await expect(actions(viewer)).toBeVisible();
  return viewer;
}

async function expectDeselected(viewer: Locator) {
  await expect(selected(viewer)).toHaveCount(0);
  await expect(actions(viewer)).toHaveCount(0);
  await expect(viewer.locator(".annotation-move")).toHaveCount(0);
  await expect(viewer.locator(".annot-item")).toHaveCount(1);
}

test("a click on an empty part of the page clears the selection", async ({ page }) => {
  const viewer = await open(page);
  const at = await pagePoint(viewer, 0.8, 0.55);
  await page.mouse.click(at.x, at.y);
  await expectDeselected(viewer);
  // Annotating goes on, and the mark can be selected again.
  await expect(viewer.locator('button[data-tool="rectangle"]')).toBeVisible();
  await viewer.locator(".annot-item").click();
  await expect(actions(viewer)).toBeVisible();
});

test("a click on the text of the page clears the selection", async ({ page }) => {
  const viewer = await open(page);
  const text = viewer.locator(".page-slot").first().locator(".text-layer span").first();
  const box = await boxOf(text);
  await page.mouse.click(box.x + 4, box.y + box.height / 2);
  await expectDeselected(viewer);
});

test("a click beside the page clears the selection", async ({ page }) => {
  const viewer = await open(page);
  const at = await besidePage(viewer);
  await page.mouse.click(at.x, at.y);
  await expectDeselected(viewer);
});

test("dragging and scrolling keep the selection", async ({ page }) => {
  const viewer = await open(page);
  const from = await pagePoint(viewer, 0.2, 0.5);
  const to = await pagePoint(viewer, 0.7, 0.55);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
  await page.mouse.wheel(0, 60);
  await expect
    .poll(() => viewer.locator(".viewport").evaluate((el) => el.scrollTop))
    .toBeGreaterThan(0);
  await expect(selected(viewer)).toHaveCount(1);
  await expect(actions(viewer)).toBeVisible();
});

test("a right click keeps the selection", async ({ page }) => {
  const viewer = await open(page);
  const at = await pagePoint(viewer, 0.8, 0.55);
  await page.mouse.click(at.x, at.y, { button: "right" });
  await expect(selected(viewer)).toHaveCount(1);
});

test("moving the mark and pressing its buttons keep the selection", async ({ page }) => {
  const viewer = await open(page);
  const rect = () =>
    viewer.evaluate(async (el) => {
      const [mark] = await (el as VellumViewerElement).getEngine().listAnnotations();
      return mark.rect.x;
    });
  const before = await rect();
  const mark = await boxOf(selected(viewer));
  await page.mouse.move(mark.x + 20, mark.y + 20);
  await page.mouse.down();
  await page.mouse.move(mark.x + 70, mark.y + 50, { steps: 4 });
  await page.mouse.up();
  await expect.poll(rect).toBeGreaterThan(before);
  await expect(selected(viewer)).toHaveCount(1);

  await viewer.locator(".annotation-resize").click();
  await expect(selected(viewer)).toHaveCount(1);
  // The gap around the buttons belongs to them.
  const bar = await boxOf(actions(viewer));
  await page.mouse.click(bar.x + 2, bar.y + bar.height / 2);
  await expect(actions(viewer)).toBeVisible();
  await viewer.locator('.annot-actions [data-action="delete"]').click();
  await expect(viewer.locator(".annot-item")).toHaveCount(0);
});

test("pressing a line-shaped mark selects it and keeps it selected", async ({ page }) => {
  const viewer = await open(page);
  await viewer.evaluate(async (el) => {
    const engine = (el as VellumViewerElement).getEngine();
    const base = {
      pageIndex: 0,
      color: { r: 220, g: 38, b: 38, a: 255 },
      author: null,
      createdAt: null,
    };
    await engine.addAnnotation({
      ...base,
      id: "line",
      rect: { x: 0.2, y: 0.55, width: 0.4, height: 0.02 },
      kind: {
        type: "arrow",
        start: { x: 0.2, y: 0.56 },
        end: { x: 0.6, y: 0.56 },
        strokeWidth: 4,
      },
    });
    await engine.addAnnotation({
      ...base,
      id: "area",
      rect: { x: 0.2, y: 0.65, width: 0.4, height: 0.1 },
      kind: {
        type: "polygon",
        vertices: [
          { x: 0.2, y: 0.65 },
          { x: 0.6, y: 0.65 },
          { x: 0.6, y: 0.75 },
        ],
        strokeWidth: 4,
      },
    });
    await engine.addAnnotation({
      ...base,
      id: "callout",
      rect: { x: 0.6, y: 0.45, width: 0.2, height: 0.05 },
      kind: {
        type: "callout",
        text: "Here",
        anchor: { x: 0.2, y: 0.475 },
        knee: { x: 0.6, y: 0.475 },
      },
    });
    await (el as VellumViewerElement).syncAnnotations();
  });
  for (const [id, x, y] of [
    ["line", 0.35, 0.56],
    ["area", 0.4, 0.65],
    ["callout", 0.4, 0.475],
  ] as const) {
    const mark = viewer.locator(`[data-annot-id="${id}"]`);
    await expect(mark).toHaveCount(1);
    const at = await pagePoint(viewer, x, y);
    await page.mouse.click(at.x, at.y);
    await expect(mark).toHaveClass(/selected/);
    await page.mouse.click(at.x, at.y);
    await expect(mark).toHaveClass(/selected/);
  }
});

test("a press beside the page clears a selection made while a drawing tool is on", async ({
  page,
}) => {
  const viewer = await open(page);
  await viewer.locator('button[data-tool="rectangle"]').click();
  await viewer.locator('[data-action="jump-annotation"]').click();
  await expect(selected(viewer)).toHaveCount(1);
  const at = await besidePage(viewer);
  await page.mouse.click(at.x, at.y);
  await expectDeselected(viewer);
});

test("a shift click keeps the selection", async ({ page }) => {
  const viewer = await open(page);
  const at = await pagePoint(viewer, 0.8, 0.55);
  await page.keyboard.down("Shift");
  await page.mouse.click(at.x, at.y);
  await page.keyboard.up("Shift");
  await expect(selected(viewer)).toHaveCount(1);
});

test("a finger that slips a little still clears the selection", async ({ page }) => {
  const viewer = await open(page);
  const at = await pagePoint(viewer, 0.8, 0.55);
  // Playwright cannot move a finger during a tap in every browser.
  await layer(viewer).evaluate((el, { x, y }) => {
    const shared = { bubbles: true, composed: true, button: 0 };
    const finger = { ...shared, pointerType: "touch", isPrimary: true };
    el.dispatchEvent(new PointerEvent("pointerdown", { ...finger, clientX: x, clientY: y }));
    el.dispatchEvent(new PointerEvent("pointerup", { ...finger, clientX: x + 7, clientY: y }));
    el.dispatchEvent(new MouseEvent("click", { ...shared, detail: 1, clientX: x + 7, clientY: y }));
  }, at);
  await expectDeselected(viewer);
});

test.describe("on a phone", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 760 } });

  test("a tap on an empty part of the page clears the selection", async ({ page }) => {
    const viewer = await open(page);
    const at = await pagePoint(viewer, 0.8, 0.55);
    await page.touchscreen.tap(at.x, at.y);
    await expectDeselected(viewer);
  });
});

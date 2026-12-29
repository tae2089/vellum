import { expect, type Locator, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { buildTextPdf } from "../../scripts/perf-bench-fixtures.mjs";
import { annotate } from "../more-menu";
import { replaceDocument } from "./replace-document";

type PointerKind = "pen" | "touch";
type GestureEvent =
  "pointerdown" | "pointermove" | "pointercancel" | "pointerup" | "lostpointercapture";

function pointer(layer: Locator, pointerType: PointerKind, pointerId: number) {
  return (type: GestureEvent, x: number, y: number, repeat = 1) =>
    layer.evaluate(
      (target, { pointerType, pointerId, type, x, y, repeat }) => {
        const bounds = target.getBoundingClientRect();
        const active = type === "pointerdown" || type === "pointermove";
        for (let i = 0; i < repeat; i++) {
          target.dispatchEvent(
            new PointerEvent(type, {
              pointerType,
              pointerId,
              clientX: bounds.left + x * bounds.width,
              clientY: bounds.top + y * bounds.height,
              button: type === "pointermove" || type === "pointercancel" ? -1 : 0,
              buttons: active ? 1 : 0,
              pressure: active ? 0.6 : 0,
              isPrimary: true,
              bubbles: true,
              composed: true,
              cancelable: type !== "pointercancel",
            }),
          );
        }
      },
      { pointerType, pointerId, type, x, y, repeat },
    );
}

// Queue SDK reads behind the pointer events so pending Worker writes cannot
// escape a check that the DOM alone would pass.
function snapshot(viewer: Locator) {
  return viewer.evaluate(async (el) => {
    const engine = (el as VellumViewerElement).getEngine();
    const marks = await engine.listAnnotations();
    return {
      marks: marks.map(({ id, pageIndex, kind, rect }) => ({
        id,
        pageIndex,
        type: kind.type,
        rect,
      })),
      history: await engine.getHistoryState(),
    };
  });
}

for (const input of ["pen", "touch"] as const) {
  for (const tool of ["ink", "rectangle"] as const) {
    test(`${input} cancels ${tool} without committing or ending the next gesture (#1253)`, async ({
      page,
    }) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.name));
      await page.goto("/");
      const viewer = page.locator("vellum-viewer");
      await replaceDocument(viewer, {
        name: "drawing.pdf",
        mimeType: "application/pdf",
        buffer: buildTextPdf(1),
      });
      const layer = viewer.locator('.page-slot[data-page="0"] .annotation-layer');
      await annotate(viewer);
      const control = viewer.locator(`button[data-tool="${tool}"]`);
      const undo = viewer.locator('button[data-action="undo"]');
      const redo = viewer.locator('button[data-action="redo"]');
      const draft = layer.locator(
        tool === "ink" ? ".annot-svg:not([data-annot-id]) polyline" : ".annot-draft",
      );
      const marks = layer.locator("[data-annot-id]");
      const canceled = pointer(layer, input, 41);
      const next = pointer(layer, input, 52);

      await control.click();
      await expect(layer).toHaveAttribute("data-tool", tool);
      const initial = await snapshot(viewer);
      expect(initial).toEqual({ marks: [], history: { canUndo: false, canRedo: false } });
      await canceled("pointerdown", 0.14, 0.15);
      await canceled("pointermove", 0.36, 0.25);
      await expect(draft).toBeVisible();
      await canceled("pointercancel", 0.36, 0.25);
      await expect(draft).toHaveCount(0);
      await expect(control).toHaveAttribute("aria-pressed", "true");
      expect(await snapshot(viewer)).toEqual(initial);

      await canceled("pointermove", 0.4, 0.28);
      await canceled("pointerup", 0.4, 0.28);
      await expect(draft).toHaveCount(0);
      await expect(marks).toHaveCount(0);
      await expect(undo).toBeDisabled();
      await expect(redo).toBeDisabled();
      expect(await snapshot(viewer)).toEqual(initial);

      // Keep drawing enabled even after a successful gesture so switching
      // back to Select cannot hide a duplicate pointerup.
      await viewer.evaluate(async (el) => {
        const host = el as VellumViewerElement;
        host.keepSelectedTool = true;
        await host.updateComplete;
      });
      await next("pointerdown", 0.54, 0.17);
      await next("pointermove", 0.66, 0.22);
      await expect(draft).toBeVisible();
      const current = await draft.boundingBox();
      await canceled("pointermove", 0.12, 0.37);
      await canceled("pointerup", 0.12, 0.37);
      await expect(draft).toBeVisible();
      expect(await draft.boundingBox()).toEqual(current);
      expect(await snapshot(viewer)).toEqual(initial);

      await next("pointermove", 0.79, 0.29);
      await next("pointerup", 0.79, 0.29, 2);
      await expect(draft).toHaveCount(0);
      await expect(marks).toHaveCount(1);
      await expect(marks).toHaveAttribute("data-annot-type", tool);
      await expect(tool === "ink" ? marks.locator("polyline") : marks).toBeVisible();
      await expect(control).toHaveAttribute("aria-pressed", "true");
      const completed = await snapshot(viewer);
      expect(completed.history).toEqual({ canUndo: true, canRedo: false });
      expect(completed.marks).toHaveLength(1);
      const mark = completed.marks[0];
      expect(mark).toMatchObject({ type: tool, pageIndex: 0 });
      expect(mark.rect.x).toBeCloseTo(0.54, 2);
      expect(mark.rect.y).toBeCloseTo(0.17, 2);
      expect(mark.rect.width).toBeCloseTo(0.25, 2);
      expect(mark.rect.height).toBeCloseTo(0.12, 2);

      // Exactly one history entry must undo and restore the new mark.
      await undo.click();
      await expect(marks).toHaveCount(0);
      await expect(undo).toBeDisabled();
      expect(await snapshot(viewer)).toEqual({
        marks: [],
        history: { canUndo: false, canRedo: true },
      });
      await redo.click();
      await expect(marks).toHaveCount(1);
      await expect(redo).toBeDisabled();
      expect(await snapshot(viewer)).toEqual(completed);
      expect(errors).toEqual([]);
    });
  }
}

test("a replaced single-page layer and lost capture discard the draft and keep history (#1253)", async ({
  page,
}) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, {
    name: "pages.pdf",
    mimeType: "application/pdf",
    buffer: buildTextPdf(2),
  });
  await viewer.locator('[data-view-mode="single"]').click();
  await annotate(viewer);
  await viewer.locator('button[data-tool="rectangle"]').click();
  const layer = viewer.locator(".annotation-layer");
  const draft = layer.locator(".annot-draft");
  const start = pointer(layer, "pen", 10);
  const next = pointer(layer, "pen", 22);
  await start("pointerdown", 0.1, 0.1);
  await start("pointermove", 0.3, 0.3);
  await expect(draft).toBeVisible();
  await viewer.evaluate((el) => (el as VellumViewerElement).goToPage(2));
  await expect(layer).toHaveAttribute("data-page", "1");
  await start("pointerup", 0.3, 0.3);
  await next("pointerdown", 0.3, 0.3);
  await next("pointermove", 0.4, 0.4);
  await expect(draft).toBeVisible();
  await next("pointerup", 0.4, 0.4);
  await expect(layer.locator("[data-annot-id]")).toHaveCount(1);
  const confirmed = await snapshot(viewer);
  expect(confirmed.marks[0].pageIndex).toBe(1);
  await viewer.locator('button[data-tool="rectangle"]').click();
  await start("pointerdown", 0.1, 0.1);
  await start("pointermove", 0.2, 0.3);
  await expect(draft).toBeVisible();
  await start("lostpointercapture", 0.2, 0.3);
  await expect(draft).toHaveCount(0);
  await start("pointerup", 0.2, 0.3);
  expect(await snapshot(viewer)).toEqual(confirmed);
  await next("pointerdown", 0.1, 0.2);
  await next("pointermove", 0.5, 0.3);
  await expect(draft).toBeVisible();
  await viewer.evaluate((el) => el.parentNode?.insertBefore(el, el.nextSibling));
  await expect(draft).toHaveCount(0);
  await next("pointerup", 0.5, 0.3);
  expect(await snapshot(viewer)).toEqual(confirmed);
});

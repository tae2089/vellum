import { expect, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { annotate } from "../more-menu";
import { flattenTextPdf, sheet } from "./flatten-text-fixture";
import { replaceDocument } from "./replace-document";

test.use({ viewport: { width: 1640, height: 1080 } });

test("a stationary ink click previews, commits and redoes one round dot (#1424)", async ({
  page,
}) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, {
    name: "paper.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(flattenTextPdf()),
  });
  await viewer.locator('[data-view-mode="single"]').click();
  await annotate(viewer);
  await viewer.locator('button[data-tool="ink"]').click();
  const layer = viewer.locator('.page-slot[data-page="0"] .annotation-layer');
  const preview = layer.locator(".annot-svg:not([data-annot-id]) circle");
  const dot = layer.locator('.annot-svg[data-annot-type="ink"] circle');
  await expect(layer).toHaveAttribute("data-tool", "ink");
  const bounds = await layer.boundingBox();
  if (!bounds) throw new Error("Missing drawing layer");
  const x = bounds.x + bounds.width * 0.25;
  const y = bounds.y + bounds.height * 0.6;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect(preview).toBeVisible();
  await expect(dot).toHaveCount(0);
  await page.mouse.up();
  await expect(preview).toHaveCount(0);
  await expect(dot).toBeVisible();
  const info = await viewer.evaluate(async (el) => {
    const engine = (el as VellumViewerElement).getEngine();
    const marks = await engine.listAnnotations();
    const kind = marks[0].kind;
    if (kind.type !== "ink") throw new Error("Expected ink");
    return { count: marks.length, strokes: kind.strokes, width: kind.strokeWidth };
  });
  expect(info.count).toBe(1);
  expect(info.strokes).toHaveLength(1);
  expect(info.strokes[0]).toHaveLength(1);
  const check = async (cx: number, cy: number, diameter: number) => {
    const box = await dot.boundingBox();
    if (!box) throw new Error("Missing dot");
    expect(Math.abs(box.x + box.width / 2 - cx)).toBeLessThanOrEqual(1);
    expect(Math.abs(box.y + box.height / 2 - cy)).toBeLessThanOrEqual(1);
    expect(Math.abs(box.width - diameter)).toBeLessThanOrEqual(0.25);
    expect(Math.abs(box.height - diameter)).toBeLessThanOrEqual(0.25);
  };
  const diameter = info.width * sheet.width;
  await check(x, y, diameter);
  await annotate(viewer);
  await viewer.locator('button[data-action="undo"]').click();
  await expect(dot).toHaveCount(0);
  await viewer.locator('button[data-action="redo"]').click();
  await expect(dot).toHaveCount(1);
  await viewer.getByRole("button", { name: "Rotate", exact: true }).click();
  await viewer.evaluate(async (el) => {
    const host = el as VellumViewerElement;
    host.getEngine().setZoom(1.25);
    await host.updateComplete;
  });
  await expect(layer.locator(".annot-svg")).toHaveAttribute("viewBox", "0 0 525 800");
  const rotated = await layer.boundingBox();
  if (!rotated) throw new Error("Missing rotated layer");
  const point = info.strokes[0][0];
  await check(
    rotated.x + (1 - point.y) * rotated.width,
    rotated.y + point.x * rotated.height,
    diameter * 1.25,
  );
});

for (const [initial, moved, expected] of [
  [1, 770, 1.5],
  [4, 770, 4],
  [0.25, 670, 0.25],
]) {
  test(`pinching at ${initial * 100}% with a stationary first finger does not commit ink (#1424)`, async ({
    page,
  }) => {
    await page.goto("/");
    const viewer = page.locator("vellum-viewer");
    await replaceDocument(viewer, {
      name: "pinch.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from(flattenTextPdf()),
    });
    await viewer.evaluate(
      (el, zoom) => (el as VellumViewerElement).getEngine().setZoom(zoom),
      initial,
    );
    await expect(
      viewer.locator(".viewer-dock").getByText(`${initial * 100}%`, { exact: true }),
    ).toBeVisible();
    await annotate(viewer);
    await viewer.locator('button[data-tool="ink"]').click();
    const layer = viewer.locator('.page-slot[data-page="0"] .annotation-layer');
    const touch = (type: string, pointerId: number) =>
      layer.dispatchEvent(type, {
        pointerId,
        pointerType: "touch",
        button: 0,
        buttons: type === "pointerdown" ? 1 : 0,
        clientX: 520 + pointerId * 100,
        clientY: 380,
        bubbles: true,
        composed: true,
      });
    await touch("pointerdown", 1);
    await expect(layer.locator(".annot-svg circle")).toHaveCount(1);
    await touch("pointerdown", 2);
    // Model a second finger moving 50 px without moving the original point.
    await layer.evaluate((el, moved) => {
      function gesture(type: string, x: number) {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(event, "touches", {
          value: [
            { clientX: 620, clientY: 380 },
            { clientX: x, clientY: 380 },
          ],
        });
        el.dispatchEvent(event);
      }
      gesture("touchstart", 720);
      gesture("touchmove", moved);
    }, moved);
    await expect(
      viewer.locator(".viewer-dock").getByText(`${expected * 100}%`, { exact: true }),
    ).toBeVisible();
    await touch("pointerup", 2);
    await touch("pointerup", 1);
    await expect(layer.locator(".annot-svg circle")).toHaveCount(0);
    const state = await viewer.evaluate(async (el) => {
      const engine = (el as VellumViewerElement).getEngine();
      return { marks: await engine.listAnnotations(), history: await engine.getHistoryState() };
    });
    expect(state).toEqual({ marks: [], history: { canUndo: false, canRedo: false } });
  });
}

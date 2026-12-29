import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/vellum-viewer.js";
import { pressMore } from "../more-menu";
import { replaceDocument } from "./replace-document";

const PDF = path.resolve("tests/fixtures/korean-sample.pdf");
type Mode = "continuous" | "single" | "facing";

async function openPdf(page: Page, width: number) {
  await page.setViewportSize({ width, height: 800 });
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();
  await replaceDocument(viewer, PDF);
  await expect(viewer.locator(".text-layer").first()).toContainText("한글 PDF 렌더링 테스트");
  return viewer;
}

async function checkEdges(viewer: Locator, mode: Mode, zoom: number, centered: boolean) {
  await expect(viewer.locator(".viewer-dock").getByText(`${zoom}%`, { exact: true })).toBeVisible();
  const viewport = viewer.locator(`.viewport.view-${mode}`);
  await expect(viewport.locator(".page-slot")).toHaveCount(mode === "single" ? 1 : 2);
  const bounds = await viewport.evaluate((el, facing) => {
    const slots = el.querySelectorAll(".page-slot");
    const first = slots[0];
    const last = facing ? slots[1] : first;
    const origin = el.getBoundingClientRect().left + el.clientLeft;
    el.scrollLeft = 0;
    const left = first.getBoundingClientRect().left - origin;
    const width = last.getBoundingClientRect().right - origin - left;
    el.scrollLeft = el.scrollWidth;
    const right = origin + el.clientWidth - last.getBoundingClientRect().right;
    const travel = el.scrollLeft;
    el.scrollLeft = 0;
    return { left, right, width, travel, available: el.clientWidth };
  }, mode === "facing");

  const context = `${mode} at ${zoom}%: ${JSON.stringify(bounds)}`;
  // Both outside edges must actually enter the scrollport, including both pages of a spread.
  for (const distance of [bounds.left, bounds.right]) {
    expect(distance, context).toBeGreaterThanOrEqual(-1);
    expect(distance, context).toBeLessThan(bounds.available);
  }
  if (centered) {
    expect(bounds.width, context).toBeLessThan(bounds.available);
    expect(Math.abs(bounds.left - bounds.right), context).toBeLessThanOrEqual(1);
    expect(bounds.travel, context).toBe(0);
  } else {
    expect(bounds.width, context).toBeGreaterThan(bounds.available);
    expect(bounds.travel, context).toBeGreaterThan(0);
  }
}

test("centers small pages and keeps both edges reachable through 400% zoom (#1374)", async ({
  page,
}) => {
  const viewer = await openPdf(page, 1280);
  const mode = (name: string) => viewer.locator(`[data-view-mode="${name}"]`);
  const zoomIn = viewer.getByRole("button", { name: "Zoom in", exact: true });
  const zoomOut = viewer.getByRole("button", { name: "Zoom out", exact: true });
  await checkEdges(viewer, "continuous", 100, true);
  for (let zoom = 75; zoom >= 25; zoom -= 25) {
    await zoomOut.click();
    await checkEdges(viewer, "continuous", zoom, true);
  }
  for (let zoom = 50; zoom <= 400; zoom += 25) {
    await zoomIn.click();
    await checkEdges(viewer, "continuous", zoom, zoom <= 150);
    if (zoom === 75 || zoom === 400) {
      for (const layout of ["single", "facing"] as const) {
        await mode(layout).click();
        await checkEdges(viewer, layout, zoom, zoom === 75);
      }
      await mode("continuous").click();
    }
  }
});

test("reaches both edges at 100% in all layouts on a 390px screen (#1374)", async ({ page }) => {
  const viewer = await openPdf(page, 390);
  await expect(viewer.locator(".sidebar")).toBeHidden();
  // The document opens at the width of the screen.
  await viewer.evaluate((el) => (el as VellumViewerElement).getEngine().setZoom(1));
  for (const mode of ["continuous", "single", "facing"] as const) {
    await pressMore(viewer, `menu-view-${mode}`);
    await checkEdges(viewer, mode, 100, false);
  }
});

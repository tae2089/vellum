import path from "node:path";
import { expect, test } from "@playwright/test";
import type { MeasurementPoint } from "../../packages/core/src/index.js";
import type { VellumMeasurementLayerElement } from "../../packages/ui/src/components/measurement-layer.js";
import { loadDemoComponents } from "./load-demo-components";

const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;
const crossing = { x: 541, y: 320 };

test("CAD overlay finds a nearby intersection after the global candidate cap #4168", async ({
  page,
}) => {
  await page.goto("/");
  await loadDemoComponents(page, "vellum-measurement-layer");
  await page.evaluate(async (url) => {
    const { DxfCadDocumentAdapter }: typeof import("../../packages/core/src/index.js") =
      await import(url);
    const line = (x1: number, y1: number, x2: number, y2: number) =>
      `0\nLINE\n8\n0\n10\n${x1}\n20\n${y1}\n11\n${x2}\n21\n${y2}\n`;
    // The 720×480 drawing fits a native 800×600 page with the DXF renderer's
    // 40 px padding at scale 1. Only the main horizontal intersects the columns.
    const drawing = [
      line(0, 0, 720, 0),
      ...Array.from({ length: 501 }, (_, index) => line(index + 1, -28, index + 1, 16)),
      line(600, -240, 720, -240),
      line(600, 240, 720, 240),
    ].join("");
    const bytes = new TextEncoder().encode(
      `0\nSECTION\n2\nENTITIES\n${drawing}0\nENDSEC\n0\nEOF\n`,
    );
    const adapter = new DxfCadDocumentAdapter();
    const documentInfo = await adapter.load(
      { bytes, fileName: "dense-intersections.dxf", mimeType: "image/vnd.dxf" },
      {},
    );
    const { width, height } = documentInfo.pages[0];
    const host = document.createElement("section");
    host.dataset.testid = "cad-snap-fixture";
    host.style.cssText = `position:fixed; top:68px; left:50%; transform:translateX(-50%); width:${width}px; height:${height}px; z-index:10;`;
    const canvas = document.createElement("canvas");
    const layer = document.createElement(
      "vellum-measurement-layer",
    ) as VellumMeasurementLayerElement;
    layer.width = width;
    layer.height = height;
    layer.snapTolerancePx = 0.75;
    layer.style.cssText = "position:absolute; inset:0; background:transparent; border:0;";
    const project = ({ x, y }: MeasurementPoint) => ({ x: x + 40, y: 320 - y });
    layer.snapSegments = adapter
      .getSnapSegments()
      .map(({ a, b }) => ({ a: project(a), b: project(b) }));
    host.append(canvas, layer);
    document.body.append(host);
    await adapter.renderPage(0, canvas, { scale: 1, devicePixelRatio: 1 });
  }, apiUrl);

  const layer = page.getByTestId("cad-snap-fixture").locator("vellum-measurement-layer");
  const overlay = layer.locator('svg[role="img"]');
  await expect(overlay).toBeVisible();
  const bounds = await overlay.boundingBox();
  if (!bounds) throw new Error("Missing measurement overlay geometry");
  await page.mouse.move(bounds.x + crossing.x, bounds.y + crossing.y);
  const badge = layer.locator("[data-snap-badge]");
  await expect(badge).toHaveText("Intersection (541, 320)");

  await layer.evaluate((node: VellumMeasurementLayerElement) => {
    node.snapSegments = [...node.snapSegments].reverse();
  });
  await expect(badge).toHaveText("Intersection (541, 320)");
});

test("DXF model coordinates preserve micro-coordinate snap targets #4167", async ({ page }) => {
  await page.goto("/");
  await loadDemoComponents(page, "vellum-measurement-layer");
  const counts = await page.evaluate(async (url) => {
    const {
      DxfCadDocumentAdapter,
      snapPointToSegments,
    }: typeof import("../../packages/core/src/index.js") = await import(url);
    const bytes = new TextEncoder().encode(
      "0\nSECTION\n2\nENTITIES\n" +
        "0\nLINE\n8\n0\n10\n0\n20\n0\n11\n0.0001\n21\n0\n" +
        "0\nLINE\n8\n0\n10\n0.00005\n20\n-0.00005\n11\n0.00005\n21\n0.00005\n" +
        "0\nENDSEC\n0\nEOF\n",
    );
    const adapter = new DxfCadDocumentAdapter();
    const info = await adapter.load(
      { bytes, fileName: "micro-intersection.dxf", mimeType: "image/vnd.dxf" },
      {},
    );
    const { width, height } = info.pages[0];
    const host = document.createElement("section");
    host.dataset.testid = "cad-micro-snap-fixture";
    host.style.cssText = `position:fixed; top:68px; left:50%; transform:translateX(-50%); width:${width}px; height:${height}px; z-index:10;`;
    const canvas = document.createElement("canvas");
    const layer = document.createElement(
      "vellum-measurement-layer",
    ) as VellumMeasurementLayerElement;
    layer.width = width;
    layer.height = height;
    layer.style.cssText = "position:absolute; inset:0; background:transparent; border:0;";
    const segments = adapter.getSnapSegments();
    // The DXF renderer fits this square drawing to the height of the page
    // inside its 40px padding. Query in model space before projecting the snap.
    const padding = 40;
    const scale = (height - 2 * padding) / 0.0001;
    layer.addEventListener("pointermove", (event) => {
      const bounds = layer.getBoundingClientRect();
      const cursor = {
        x: (event.clientX - bounds.left - padding) / scale,
        y: (height / 2 - event.clientY + bounds.top) / scale,
      };
      const snap = snapPointToSegments(cursor, segments, {
        kinds: ["intersection"],
        tolerancePx: 12 / scale,
      });
      layer.snapPreview = snap && {
        ...snap,
        x: padding + snap.x * scale,
        y: height / 2 - snap.y * scale,
        distance: snap.distance * scale,
      };
    });
    host.append(canvas, layer);
    document.body.append(host);
    await adapter.renderPage(0, canvas, { scale: 1, devicePixelRatio: 1 });
    return {
      endpoints: adapter.getSnapTargets(["endpoint"]).length,
      intersections: adapter.getSnapTargets(["intersection"]).length,
    };
  }, apiUrl);
  expect(counts).toEqual({ endpoints: 4, intersections: 1 });

  const layer = page.getByTestId("cad-micro-snap-fixture").locator("vellum-measurement-layer");
  await expect(layer).toBeVisible();
  const bounds = await layer.boundingBox();
  if (!bounds) throw new Error("Missing measurement overlay geometry");
  await page.mouse.move(bounds.x + 300, bounds.y + 300);
  await expect(layer.locator("[data-snap-badge]")).toHaveText("Intersection (300, 300)");
});

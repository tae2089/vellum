import { expect, type Locator, type Page, test } from "@playwright/test";
import type { Rotation } from "../../packages/core/src/index.js";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { mockPrinting, type PrintSnapshot } from "./mock-printing";
import { openTextSample } from "./text-selection";

test.use({ viewport: { width: 1720, height: 1200 }, deviceScaleFactor: 1 });

const marks = [
  {
    type: "underline",
    rect: { x: 0.19, y: 0.38, width: 0.5, height: 0.045 },
    color: { r: 224, g: 0, b: 224, a: 255 },
  },
  {
    type: "strikeOut",
    rect: { x: 0.31, y: 0.61, width: 0.5, height: 0.045 },
    color: { r: 0, g: 176, b: 0, a: 255 },
  },
] as const;

type Mark = (typeof marks)[number];
type Size = { width: number; height: number };
type Bounds = { left: number; top: number; right: number; bottom: number };

async function annotate(viewer: Locator) {
  const size = await viewer.evaluate(async (el, marks) => {
    const host = el as VellumViewerElement;
    const engine = host.getEngine();
    const page = engine.getState().document?.pages[0];
    if (!page) throw new Error("Missing first page");
    for (const { type, rect, color } of marks) {
      await engine.addAnnotation({
        id: type,
        pageIndex: 0,
        rect,
        color,
        author: null,
        createdAt: null,
        kind: { type, quads: [rect] },
      });
    }
    await host.syncAnnotations();
    return { width: page.width, height: page.height };
  }, marks);
  await expect(viewer.locator(".annot-underline")).toBeVisible();
  await expect(viewer.locator(".annot-strikeout")).toBeVisible();
  return size;
}

// Compute the 2 px strip on the original sheet first, then rotate the sheet.
// The underline touches the inside of the bottom, left, top and right edges.
function expectedStrip(mark: Mark, original: Size, angle: Rotation): Bounds {
  const { rect, type } = mark;
  const underline = type === "underline";
  const left = rect.x * original.width;
  const right = (rect.x + rect.width) * original.width;
  const anchor = (rect.y + rect.height * (underline ? 1 : 0.5)) * original.height;
  const top = anchor - (underline ? 2 : 1);
  let strip = { left, right, top, bottom: top + 2 };
  let { width, height } = original;
  for (let turn = 0; turn < angle; turn += 90) {
    strip = {
      left: height - strip.bottom,
      right: height - strip.top,
      top: strip.left,
      bottom: strip.right,
    };
    [width, height] = [height, width];
  }
  return strip;
}

// Runs inside the browser. Only page dimensions and measured ink leave the page.
async function measurePages({ frame }: { frame: Promise<PrintSnapshot> }, screenshot: string) {
  function empty() {
    return { left: Infinity, right: 0, top: Infinity, bottom: 0, area: 0 };
  }
  function include(ink: ReturnType<typeof empty>, x: number, y: number, coverage: number) {
    ink.left = Math.min(ink.left, x);
    ink.top = Math.min(ink.top, y);
    ink.right = Math.max(ink.right, x + 1);
    ink.bottom = Math.max(ink.bottom, y + 1);
    ink.area += coverage;
  }
  function metrics(ink: ReturnType<typeof empty>, scale: number) {
    if (!ink.area) throw new Error("Missing markup pixels");
    const length = Math.max(ink.right - ink.left, ink.bottom - ink.top);
    return {
      left: ink.left / scale,
      right: ink.right / scale,
      top: ink.top / scale,
      bottom: ink.bottom / scale,
      thickness: ink.area / length / scale,
    };
  }
  async function measure(src: string, scale: number) {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement("canvas");
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Missing canvas context");
    ctx.drawImage(image, 0, 0);
    const pixels = ctx.getImageData(0, 0, width, height).data;
    const underline = empty();
    const strikeOut = empty();
    for (let i = 0; i < pixels.length; i += 4) {
      const r = pixels[i];
      const g = pixels[i + 1];
      const b = pixels[i + 2];
      // Color differences eliminate gray text and give fractional coverage
      // for antialiased pixels blended with the white paper.
      const magenta = (Math.min(r, b) - g) / 224;
      const green = (g - Math.max(r, b)) / 176;
      if (magenta > 0.1) include(underline, (i / 4) % width, Math.floor(i / 4 / width), magenta);
      if (green > 0.1) include(strikeOut, (i / 4) % width, Math.floor(i / 4 / width), green);
    }
    return {
      width: width / scale,
      height: height / scale,
      underline: metrics(underline, scale),
      strikeOut: metrics(strikeOut, scale),
    };
  }

  const print = await frame;
  if (!print.inFrame || print.pageCount !== 2 || !print.sources[0]?.startsWith("data:image/png;")) {
    throw new Error("Expected the first rendered PNG in the two-page print frame");
  }
  return {
    screen: await measure(`data:image/png;base64,${screenshot}`, 1),
    print: await measure(print.sources[0], 2),
  };
}

async function capture(page: Page, viewer: Locator, angle: Rotation) {
  if (angle) await viewer.getByRole("button", { name: "Rotate", exact: true }).click();
  const first = viewer.locator('.page-slot[data-page="0"]');
  await expect(first.locator(".text-layer")).toHaveAttribute("data-rotation", String(angle));
  const layer = first.locator(".annotation-layer");
  await layer.scrollIntoViewIfNeeded();
  const screenshot = await layer.screenshot({ scale: "css", animations: "disabled" });
  const snapshot = await page.evaluateHandle(() => ({
    frame: new Promise<PrintSnapshot>((resolve) => {
      window.addEventListener(
        "test-print",
        (event) => resolve((event as CustomEvent<PrintSnapshot>).detail),
        { once: true },
      );
    }),
  }));
  try {
    await viewer.locator('button[data-action="print"]').click();
    return await snapshot.evaluate(measurePages, screenshot.toString("base64"));
  } finally {
    await snapshot.dispose();
  }
}

function near(actual: number, expected: number, tolerance: number, label: string) {
  expect(Math.abs(actual - expected), `${label}: ${actual} vs ${expected}`).toBeLessThanOrEqual(
    tolerance,
  );
}

type Raster = Awaited<ReturnType<typeof measurePages>>["screen"];
const edges = ["left", "top", "right", "bottom"] as const;

function checkRaster(page: Raster, surface: "screen" | "print", original: Size, angle: Rotation) {
  const vertical = angle === 90 || angle === 270;
  near(page.width, vertical ? original.height : original.width, 1.5, `${surface} page width`);
  near(page.height, vertical ? original.width : original.height, 1.5, `${surface} page height`);
  const tolerance = surface === "screen" ? 1.75 : 1;
  for (const mark of marks) {
    const label = `${surface} ${mark.type}`;
    const ink = page[mark.type];
    const expected = expectedStrip(mark, original, angle);
    const width = ink.right - ink.left;
    const height = ink.bottom - ink.top;
    expect(height > width, `${label} vertical`).toBe(vertical);
    near(vertical ? height : width, original.width / 2, 2, `${label} length`);
    near(ink.thickness, 2, 0.35, `${label} thickness`);
    for (const edge of edges) {
      near(ink[edge], expected[edge], tolerance, `${label} ${edge}`);
    }
  }
}

test("underline and strikeout keep their orientation and placement in print (#1363)", async ({
  page,
}) => {
  await mockPrinting(page);
  const viewer = await openTextSample(page, "korean-sample.pdf");
  await expect(viewer.locator(".viewer-dock").getByText("100%", { exact: true })).toBeVisible();
  const original = await annotate(viewer);
  for (const angle of [0, 90, 180, 270] as const) {
    await test.step(`Compare the screen and 2× print at ${angle}°`, async () => {
      const { screen, print } = await capture(page, viewer, angle);
      checkRaster(screen, "screen", original, angle);
      checkRaster(print, "print", original, angle);
      for (const { type } of marks) {
        for (const edge of edges) {
          near(print[type][edge], screen[type][edge], 2, `${type} parity ${edge}`);
        }
      }
    });
  }
});

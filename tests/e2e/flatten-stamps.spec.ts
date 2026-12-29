import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, type Locator, type Page, type TestInfo, test } from "@playwright/test";
import { annotate, openMore, pressFlatten } from "../more-menu";

const pdf = path.resolve("tests/fixtures/korean-sample.pdf");
const stamps = [
  { label: "APPROVED", x: 0.31, y: 0.45 },
  { label: "DRAFT", x: 0.69, y: 0.45 },
] as const;
type Stamp = (typeof stamps)[number];
type Point = { x: number; y: number };
type Box = Point & { width: number; height: number };

test.use({ viewport: { width: 1720, height: 1140 }, deviceScaleFactor: 1 });

async function openPdf(page: Page, viewer: Locator, source: string | Buffer) {
  const ready = await viewer.evaluateHandle((host) => ({
    loaded: new Promise<void>((resolve) => {
      host.addEventListener("document-load", () => resolve(), { once: true });
    }),
  }));
  const opening = page.waitForEvent("filechooser");
  await openMore(viewer);
  await viewer.locator('[data-action="open-file"]').click();
  const picker = await opening;
  await picker.setFiles(
    typeof source === "string"
      ? source
      : {
          name: "flattened-stamps.pdf",
          mimeType: "application/pdf",
          buffer: source,
        },
  );
  if (typeof source !== "string")
    await viewer.getByRole("button", { name: "Discard and open" }).click();
  await ready.evaluate(({ loaded }) => loaded);
  await ready.dispose();
  await expect(viewer.locator(".viewer-dock").getByText("100%", { exact: true })).toBeVisible();
  const first = viewer.locator('.page-slot[data-page="0"]');
  await expect(first.locator(".text-layer")).toContainText("Vellum 한글 PDF");
  await expect(first.locator("canvas")).toBeVisible();
}

async function layerBox(viewer: Locator) {
  const box = await viewer.locator('.page-slot[data-page="0"] .annotation-layer').boundingBox();
  if (!box) throw new Error("Missing first page");
  return box;
}

async function place(page: Page, viewer: Locator, stamp: Stamp) {
  await annotate(viewer);
  await viewer.locator('button[data-tool="stamp"]').click();
  await viewer.locator(`[data-stamp="${stamp.label}"]`).click();
  const box = await layerBox(viewer);
  await page.mouse.click(box.x + box.width * stamp.x, box.y + box.height * stamp.y);
  await expect(viewer.locator(`.annot-stamp[data-stamp-label="${stamp.label}"]`)).toBeVisible();
}

// Capture the same patch of white paper, regardless of whether the ink comes
// from a DOM overlay or from the saved PDF's page bitmap.
async function ink(page: Page, info: TestInfo, box: Box, stamp: Stamp, stage: string) {
  const cx = box.x + box.width * stamp.x;
  const cy = box.y + box.height * stamp.y;
  const clip = { x: Math.round(cx) - 80, y: Math.round(cy) - 50, width: 160, height: 100 };
  const png = await page.screenshot({ clip, scale: "css" });
  await info.attach(`${stamp.label}-${stage}`, { body: png, contentType: "image/png" });
  return page.evaluate(
    async ({ data, green, x0, y0 }) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas unavailable");
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      const points: Point[] = [];
      for (let i = 0; i < pixels.length; i += 4) {
        const r = pixels[i];
        const g = pixels[i + 1];
        const b = pixels[i + 2];
        // Include antialiased pixels blended with white, but exclude neutral text.
        const matches = green
          ? g - r > 55 && g - b > 30
          : r < 194 && b - r > 13 && b - r < 60 && g - r > 4;
        if (matches) {
          points.push({
            x: ((i / 4) % canvas.width) + 0.5 - x0,
            y: Math.floor(i / 4 / canvas.width) + 0.5 - y0,
          });
        }
      }
      return points;
    },
    {
      data: png.toString("base64"),
      green: stamp.label === "APPROVED",
      x0: cx - clip.x,
      y0: cy - clip.y,
    },
  );
}

function slope(points: Point[]) {
  expect(points.length, "continuous horizontal border").toBeGreaterThan(60);
  const meanX = points.reduce((sum, p) => sum + p.x, 0) / points.length;
  const covariance = points.reduce((sum, p) => sum + (p.x - meanX) * p.y, 0);
  const variance = points.reduce((sum, p) => sum + (p.x - meanX) ** 2, 0);
  return (Math.atan(covariance / variance) * 180) / Math.PI;
}

function straighten(points: Point[], angle: number) {
  const rad = (angle * Math.PI) / 180;
  const sin = Math.sin(rad);
  const cos = Math.cos(rad);
  return points.map(({ x, y }) => ({ x: x * cos + y * sin, y: y * cos - x * sin }));
}

function bounds(points: Point[]) {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const left = Math.min(...xs);
  const right = Math.max(...xs);
  const top = Math.min(...ys);
  const bottom = Math.max(...ys);
  return {
    x: (left + right) / 2,
    y: (top + bottom) / 2,
    width: right - left + 1,
    height: bottom - top + 1,
  };
}

// Capital letters share a baseline and cap height. Find the narrowest parallel
// band containing their ink, independently of the angle measured on the frame.
function labelAngle(points: Point[]) {
  let best = { angle: 0, height: Number.POSITIVE_INFINITY };
  for (let tenth = -180; tenth <= 180; tenth++) {
    const angle = tenth / 10;
    const { height } = bounds(straighten(points, angle));
    if (height < best.height) best = { angle, height };
  }
  return best.angle;
}

function measure(points: Point[], box: Box) {
  const width = box.width * 0.2;
  const height = box.height * 0.06;
  const middle = points.filter((p) => Math.abs(p.x) < width * 0.35);
  const top = slope(middle.filter((p) => p.y < -height * 0.29));
  const bottom = slope(middle.filter((p) => p.y > height * 0.29));
  const angle = (top + bottom) / 2;
  const level = straighten(points, angle);
  const letters = level.filter(
    (p) => Math.abs(p.x) < width / 2 - 6 && Math.abs(p.y) < height / 2 - 6,
  );
  expect(letters.length, "visible stamp lettering").toBeGreaterThan(65);
  const frame = bounds(level);
  const label = bounds(letters);
  return { top, bottom, frame, label, tilt: angle + labelAngle(letters) };
}

type Metrics = ReturnType<typeof measure>;

function checkGeometry(stamp: Stamp, box: Box, result: Metrics) {
  const { frame, label, top, bottom, tilt } = result;
  const near = (actual: number, expected: number, tolerance: number, name: string) =>
    expect(Math.abs(actual - expected), `${stamp.label} ${name}: ${actual}`).toBeLessThanOrEqual(
      tolerance,
    );
  near(top, -6, 1.1, "upper border angle");
  near(bottom, -6, 1.1, "lower border angle");
  near(tilt, -6, 2.8, "label angle");
  near(frame.x, 0, 2, "horizontal placement");
  near(frame.y, 0, 2, "vertical placement");
  near(frame.width, box.width * 0.2, 3, "frame width");
  near(frame.height, box.height * 0.06, 3, "frame height");
  near(label.x, frame.x, 3, "label horizontal centering");
  near(label.y, frame.y, 3, "label vertical centering");
  near(label.height, 10, 3, "cap height");
  near(label.width, stamp.label === "APPROVED" ? 82 : 48, 12, "lettering width");
}

function compare(before: Metrics, after: Metrics) {
  for (const key of ["x", "y", "width", "height"] as const) {
    expect(Math.abs(after.frame[key] - before.frame[key]), `frame ${key}`).toBeLessThanOrEqual(3);
    const tolerance = key === "width" ? before.label.width * 0.15 : 2.5;
    expect(Math.abs(after.label[key] - before.label[key]), `label ${key}`).toBeLessThanOrEqual(
      tolerance,
    );
  }
  expect(Math.abs(after.tilt - before.tilt), "label angle change").toBeLessThanOrEqual(3);
}

test("Flatten PDF preserves the frame and centered label of both stamp presets at 100% (#1527)", async ({
  page,
}, info) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await openPdf(page, viewer, pdf);
  for (const stamp of stamps) await place(page, viewer, stamp);
  await page.keyboard.press("Escape");
  await expect(viewer.locator(".annot-stamp.selected")).toHaveCount(0);
  const original = await layerBox(viewer);
  const before = [];
  for (const stamp of stamps) {
    before.push(measure(await ink(page, info, original, stamp, "editing"), original));
  }

  const download = page.waitForEvent("download");
  await pressFlatten(viewer);
  const copy = await download;
  const bytes = await readFile(await copy.path());
  await openPdf(page, viewer, bytes);
  await expect(viewer.locator(".annot-stamp")).toHaveCount(0);
  const text = viewer.locator('.page-slot[data-page="0"] .text-layer');
  for (const stamp of stamps) await expect(text).toContainText(stamp.label);
  const reopened = await layerBox(viewer);
  expect(reopened.width).toBe(original.width);
  expect(reopened.height).toBe(original.height);
  for (const [i, stamp] of stamps.entries()) {
    const after = measure(await ink(page, info, reopened, stamp, "reopened"), reopened);
    checkGeometry(stamp, original, before[i]);
    checkGeometry(stamp, reopened, after);
    compare(before[i], after);
  }
});

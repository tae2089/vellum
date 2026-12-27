import { readFile } from "node:fs/promises";
import { expect, type Locator, type TestInfo, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { flattenTextPdf, sheet } from "./flatten-text-fixture";
import { replaceDocument } from "./replace-document";

test.use({ viewport: { width: 1560, height: 1100 }, deviceScaleFactor: 1 });

const { rotations } = sheet;
// The extra space after the first letter makes a 180-degree flip observable
// even though the line through the ink would have the same inclination.
const samples = [
  { name: "ASCII", text: "H HHHH", angle: -31 },
  { name: "Korean", text: "한 한한한", angle: 23 },
] as const;
type Sample = (typeof samples)[number];

async function open(viewer: Locator, name: string, buffer: Buffer) {
  await replaceDocument(viewer, { name, mimeType: "application/pdf", buffer });
  await viewer.getByRole("combobox", { name: "View mode" }).selectOption("single");
  const pages = await viewer.evaluate(async (element) => {
    const host = element as VellumViewerElement;
    const engine = host.getEngine();
    engine.setZoom(1);
    host.goToPage(1);
    await host.updateComplete;
    return engine.getState().document?.pages;
  });
  expect(pages?.map((p) => p.rotation)).toEqual(rotations);
  for (const p of pages ?? []) {
    expect(p.cropBox?.slice(0, 2)).toEqual([24, 32]);
    expect([p.width, p.height]).toEqual([sheet.width, sheet.height]);
  }
}

async function annotate(viewer: Locator, sample: Sample) {
  await viewer.evaluate(async (element, { text, angle }) => {
    const host = element as VellumViewerElement;
    const engine = host.getEngine();
    for (const { pageIndex } of engine.getState().document?.pages ?? []) {
      await engine.addAnnotation({
        id: `watermark-${pageIndex}`,
        pageIndex,
        rect: { x: 0, y: 0, width: 1, height: 1 },
        color: { r: 208, g: 0, b: 208, a: 255 },
        author: null,
        createdAt: null,
        kind: { type: "watermark", text, opacity: 0.75, rotationDeg: angle },
      });
    }
    await host.syncAnnotations();
  }, sample);
}

// Work from the actual composited page on both sides. The overlay and the
// saved ink have different fonts and sizes, so compare locations and angles.
async function measure({ src, angle }: { src: string; angle: number }) {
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
  const rad = (angle * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const occupied = new Set<number>();
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  let count = 0;
  let xSum = 0;
  let ySum = 0;
  let xx = 0;
  let xy = 0;
  let yy = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    // Keep only the magenta watermark, ignoring grayscale page content.
    if (Math.min(pixels[i], pixels[i + 2]) - pixels[i + 1] < 45) continue;
    const x = ((i / 4) % width) + 0.5 - width / 2;
    const y = Math.floor(i / 4 / width) + 0.5 - height / 2;
    count++;
    xSum += x;
    ySum += y;
    xx += x * x;
    xy += x * y;
    yy += y * y;
    const along = c * x + s * y;
    const across = -s * x + c * y;
    occupied.add(Math.round(along));
    left = Math.min(left, along);
    right = Math.max(right, along);
    top = Math.min(top, across);
    bottom = Math.max(bottom, across);
  }
  if (!count) throw new Error("No watermark pixels");
  // Principal axis of the measured pixels, independent of the expected angle.
  xx -= (xSum * xSum) / count;
  xy -= (xSum * ySum) / count;
  yy -= (ySum * ySum) / count;
  const tilt = (Math.atan2(2 * xy, xx - yy) * 90) / Math.PI;
  let gap = 0;
  let gapCenter = 0;
  let last = Math.round(left);
  for (let pos = last + 1; pos <= Math.round(right); pos++) {
    if (!occupied.has(pos)) continue;
    if (pos - last > gap) {
      gap = pos - last;
      gapCenter = (pos + last) / 2;
    }
    last = pos;
  }
  const u = (left + right) / 2;
  const v = (top + bottom) / 2;
  return {
    count,
    tilt,
    x: c * u - s * v,
    y: s * u + c * v,
    gapFraction: (gapCenter - left) / (right - left),
  };
}

async function inspect(
  viewer: Locator,
  info: TestInfo,
  sample: Sample,
  stage: "editing" | "flattened",
) {
  const results = [];
  for (const [index, rotation] of rotations.entries()) {
    if (index) await viewer.getByRole("button", { name: "Next", exact: true }).click();
    const slot = viewer.locator(`.page-slot[data-page="${index}"]`);
    // The fixture's title is extracted after the bitmap is rendered.
    await expect(slot.locator(".text-layer")).toBeVisible();
    await expect(slot.locator(".annot-watermark")).toHaveCount(stage === "editing" ? 1 : 0);
    const png = await slot.locator(".annotation-layer").screenshot({
      animations: "disabled",
      scale: "css",
    });
    const label = `${sample.name}-${rotation}-${stage}`;
    await info.attach(label, { body: png, contentType: "image/png" });
    const result = await viewer.page().evaluate(measure, {
      src: `data:image/png;base64,${png.toString("base64")}`,
      angle: sample.angle,
    });
    expect(result.count, label).toBeGreaterThan(250);
    expect(Math.abs(result.tilt - sample.angle), label).toBeLessThan(3);
    expect(Math.hypot(result.x, result.y), label).toBeLessThan(11);
    expect(result.gapFraction, label).toBeGreaterThan(0.1);
    expect(result.gapFraction, label).toBeLessThan(0.4);
    results.push(result);
  }
  return results;
}

for (const sample of samples) {
  test(`flattened ${sample.name} watermark stays centered and upright at all page rotations (#1423)`, async ({
    page,
  }, info) => {
    await page.goto("/");
    const viewer = page.locator("vellum-viewer");
    await open(viewer, "watermarks.pdf", Buffer.from(flattenTextPdf([24, 32])));
    await annotate(viewer, sample);
    const before = await inspect(viewer, info, sample, "editing");

    const downloading = page.waitForEvent("download");
    await viewer.locator('button[data-action="flatten-pdf"]').click();
    const download = await downloading;
    await open(viewer, "flattened.pdf", await readFile(await download.path()));
    const after = await inspect(viewer, info, sample, "flattened");
    for (const [i, rotation] of rotations.entries()) {
      const label = `/Rotate ${rotation}`;
      const drift = Math.hypot(before[i].x - after[i].x, before[i].y - after[i].y);
      expect(drift, label).toBeLessThan(12);
      expect(Math.abs(before[i].tilt - after[i].tilt), label).toBeLessThan(3);
    }
    if (sample.name === "ASCII") {
      const hits = await viewer.evaluate(async (element) => {
        const engine = (element as VellumViewerElement).getEngine();
        return (await engine.search("HHHH")).matches.map((match) => match.pageIndex);
      });
      expect(hits).toEqual([0, 1, 2, 3]);
    }
  });
}

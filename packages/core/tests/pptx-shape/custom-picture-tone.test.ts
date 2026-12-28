import { expect, it } from "vitest";
import {
  officeBitmapPointsPerPixel,
  preserveOfficeBitmapDensity,
} from "../../src/adapters/office-image-cache.js";
import { applyPptxPathFill } from "../../src/adapters/pptx/pptx-custom-geom.js";
import { tonePptxPicturePixels } from "../../src/adapters/pptx/pptx-shape/picture-tone.js";

it("#3463 applies a local image tone only on an explicitly modified image path", () => {
  const box = { x: 0, y: 0, width: 100, height: 50, paragraphs: [], fillImagePath: "image.png" };
  expect(applyPptxPathFill(box, "norm")).toBe(box);
  expect(applyPptxPathFill(box, "darken").fillImageTone).toBe(-0.4);
  expect(applyPptxPathFill(box, "lightenLess").fillImageTone).toBe(0.2);
  expect(
    applyPptxPathFill({ ...box, fillImagePath: undefined, fillColor: "#778899" }, "darken")
      .fillImageTone,
  ).toBeUndefined();
});

it("#3463 tones linear RGB without changing the picture alpha", () => {
  const normal = [95, 120, 160, 0, 110, 160, 220, 96];
  const dark = new Uint8ClampedArray(normal);
  const light = new Uint8ClampedArray(normal);
  tonePptxPicturePixels(dark, -0.4);
  tonePptxPicturePixels(light, 0.4);
  const alphas = (pixels: Uint8ClampedArray) => [pixels[3], pixels[7]];
  expect(alphas(dark)).toEqual([0, 96]);
  expect(alphas(light)).toEqual([0, 96]);
  expect(dark[5]).toBeLessThan(150);
  expect(light[5]).toBeGreaterThan(185);
});

it("#3463 a reduced derivative keeps the original physical tile size", () => {
  const source = { width: 160, height: 80 } as ImageBitmap;
  const output = { width: 40, height: 20 } as OffscreenCanvas;
  preserveOfficeBitmapDensity(source, output);
  expect(officeBitmapPointsPerPixel(output)).toEqual({ x: 3, y: 3 });
  expect(officeBitmapPointsPerPixel(source)).toEqual({ x: 0.75, y: 0.75 });
});

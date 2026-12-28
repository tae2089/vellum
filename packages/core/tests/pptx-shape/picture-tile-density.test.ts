import { expect, it } from "vitest";
import { rememberOfficeBitmapDensity } from "../../src/adapters/office-image-cache.js";
import { paintImageTile } from "../../src/adapters/pptx/pptx-shape/picture-tile.js";

function pngDensity(x: number, y: number, unit: number) {
  const bytes = new Uint8Array(29);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x89504e47);
  view.setUint32(4, 0x0d0a1a0a);
  view.setUint32(8, 9);
  view.setUint32(12, 0x70485973);
  view.setUint32(16, x);
  view.setUint32(20, y);
  view.setUint8(24, unit);
  return bytes;
}

function scales(bytes?: Uint8Array) {
  const image = { width: 96, height: 96 } as ImageBitmap;
  if (bytes) rememberOfficeBitmapDensity(image, bytes);
  let observed: { a?: number; d?: number } = {};
  const context = {
    createPattern: () => ({
      setTransform: (m: DOMMatrix2DInit) => {
        observed = m;
      },
    }),
    save() {},
    restore() {},
    fillRect() {},
  } as unknown as CanvasRenderingContext2D;
  expect(
    paintImageTile(
      context,
      image,
      { x: 0, y: 0, width: 144, height: 144 },
      { alignment: "tl", scaleX: 1, scaleY: 1, offsetX: 0, offsetY: 0 },
    ),
  ).toBe(true);
  return observed;
}

it("#3458 scales tiled PNGs using both physical density axes", () => {
  const result = scales(pngDensity(7559, 3779, 1));
  expect(result.a).toBeCloseTo(0.375, 3);
  expect(result.d).toBeCloseTo(0.75, 3);
});

it("#3458 ordinary DPI fallback is unchanged for missing, unitless or invalid density", () => {
  for (const image of [
    undefined,
    pngDensity(7559, 7559, 0),
    pngDensity(0, 0, 1),
    pngDensity(7559, 7559, 1).subarray(0, 23),
  ]) {
    expect(scales(image)).toMatchObject({ a: 0.75, d: 0.75 });
  }
});

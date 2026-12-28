import { expect, it, vi } from "vitest";
import { drawImageWithSrcRect } from "../../src/adapters/pptx/pptx-geometry.js";
import { walkShapeTree } from "../../src/adapters/pptx/pptx-shapes.js";
import { parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

it("#2864 applies stretch destination insets without changing source crop", () => {
  const xml =
    '<p:pic><p:blipFill><a:blip r:embed="r1"/><a:stretch><a:fillRect l="20%" r="20000"/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="127000" y="254000"/><a:ext cx="1270000" cy="508000"/></a:xfrm></p:spPr></p:pic>';
  const result = walkShapeTree(xml, {
    rels: new Map([["r1", "ppt/media/tex.png"]]),
    chartMap: new Map(),
    theme: parseThemeColors(""),
    slideNumber: 1,
  });
  const pic = result.images[0];
  expect(pic?.fillRect).toEqual({ l: 0.2, t: 0, r: 0.2, b: 0 });
  if (!pic) throw new Error("Picture missing");
  const drawImage = vi.fn();
  const bitmap = { width: 16, height: 16 } as ImageBitmap;
  drawImageWithSrcRect(
    { drawImage } as unknown as CanvasRenderingContext2D,
    bitmap,
    pic.x,
    pic.y,
    pic.width,
    pic.height,
    pic.srcRect,
    pic,
  );
  const [source, x, y, width, height] = drawImage.mock.calls[0] ?? [];
  expect(source).toBe(bitmap);
  expect(x).toBeCloseTo(30);
  expect(y).toBeCloseTo(20);
  expect(width).toBeCloseTo(60);
  expect(height).toBeCloseTo(40);
});

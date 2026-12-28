import { expect, it, vi } from "vitest";
import { paintPictureBackground } from "../../src/adapters/pptx/pptx-geometry.js";
import { walkShapeTree } from "../../src/adapters/pptx/pptx-shapes.js";
import { parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

it("#2865 retains the picture background and paints it inside the preset", () => {
  const xml =
    '<p:pic><p:blipFill><a:blip r:embed="r1"/></p:blipFill><p:spPr><a:prstGeom prst="ellipse"/><a:solidFill><a:srgbClr val="FFFF00"/></a:solidFill></p:spPr></p:pic>';
  const { images } = walkShapeTree(xml, {
    rels: new Map([["r1", "ppt/media/tex.png"]]),
    chartMap: new Map(),
    theme: parseThemeColors(""),
    slideNumber: 1,
  });
  const pic = images[0];
  expect(pic?.fillColor).toBe("#ffff00");
  if (!pic) throw new Error("Picture missing");
  const c = {
    fillStyle: "",
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    ellipse: vi.fn(),
    fill: vi.fn(),
  };
  paintPictureBackground(c as unknown as CanvasRenderingContext2D, pic);
  expect(c.ellipse).toHaveBeenCalledOnce();
  expect(c.fillStyle).toBe("#ffff00");
  expect(c.fill).toHaveBeenCalledOnce();
});

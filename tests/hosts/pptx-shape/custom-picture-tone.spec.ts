import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { pixels, shape } from "./shape-fixture";

function path(tone: string) {
  const points =
    '<a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:lnTo><a:pt x="100" y="0"/></a:lnTo><a:lnTo><a:pt x="100" y="100"/></a:lnTo><a:lnTo><a:pt x="0" y="100"/></a:lnTo><a:close/>';
  return `<a:custGeom><a:pathLst><a:path w="100" h="100" fill="${tone}" stroke="0">${points}</a:path></a:pathLst></a:custGeom>`;
}

test("#3463 custom image paths darken or lighten their visible pixels, without filling transparent pixels", async ({
  page,
}, info) => {
  const png = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = c.height = 32;
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable");
    ctx.fillStyle = "#7096d2";
    ctx.fillRect(16, 0, 16, 32);
    return c.toDataURL().split(",")[1] ?? "";
  });
  const fill =
    '<a:blipFill><a:blip r:embed="image"/><a:stretch><a:fillRect/></a:stretch></a:blipFill>';
  const drawing = ["norm", "darken", "lighten"]
    .map((tone, i) =>
      shape(40 + i * 180, 60, path(tone) + fill, "rect", 150, 100).replace(
        '<a:prstGeom prst="rect"/>',
        "",
      ),
    )
    .join("");
  const canvas = await openSlide(page, drawing, {
    "ppt/media/image.png": Buffer.from(png, "base64"),
    "ppt/slides/_rels/slide1.xml.rels": Buffer.from(
      '<Relationships><Relationship Id="image" Target="../media/image.png"/></Relationships>',
    ),
  });
  const [normal, dark, light, a, b, c] = await canvas.evaluate(pixels, [
    [155, 100],
    [335, 100],
    [515, 100],
    [70, 100],
    [250, 100],
    [430, 100],
  ]);
  expect(normal).toEqual([112, 150, 210, 255]);
  expect(dark?.[1]).toBeLessThan(127);
  expect(light?.[1]).toBeGreaterThan(190);
  expect([a, b, c]).toEqual([
    [255, 255, 255, 255],
    [255, 255, 255, 255],
    [255, 255, 255, 255],
  ]);
  await captureSlide(page, info, 3463);
});

import { expect, test } from "@playwright/test";
import { captureSlide, fill, openSlide } from "../pptx-table-fixture";
import { pixels, shape } from "./shape-fixture";

test("#2665 color key reveals the shape beneath a picture, and clrRepl recolors it", async ({
  page,
}, info) => {
  const image = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = c.height = 12;
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("No canvas");
    ctx.fillStyle = "#ff0000";
    ctx.fillRect(0, 0, 6, 12);
    ctx.fillStyle = "#0000ff";
    ctx.fillRect(6, 0, 6, 12);
    return c.toDataURL().split(",")[1] ?? "";
  });
  const pic = (x: number, effect: string) =>
    `<p:pic><p:blipFill><a:blip r:embed="r1">${effect}</a:blip></p:blipFill><p:spPr><a:xfrm><a:off x="${x * 12700}" y="508000"/><a:ext cx="1524000" cy="1016000"/></a:xfrm></p:spPr></p:pic>`;
  const change =
    '<a:clrChange><a:clrFrom><a:srgbClr val="FF0000"/></a:clrFrom><a:clrTo><a:srgbClr val="FF0000"><a:alpha val="0"/></a:srgbClr></a:clrTo></a:clrChange>';
  const replace = '<a:clrRepl><a:srgbClr val="00AA00"/></a:clrRepl>';
  const canvas = await openSlide(
    page,
    shape(40, 40, fill("FFFF00"), "rect", 120, 80) + pic(40, change) + pic(200, replace),
    {
      "ppt/media/color.png": Buffer.from(image, "base64"),
      "ppt/slides/_rels/slide1.xml.rels": Buffer.from(
        '<Relationships><Relationship Id="r1" Target="../media/color.png"/></Relationships>',
      ),
    },
  );
  expect(
    await canvas.evaluate(pixels, [
      [65, 80],
      [135, 80],
      [220, 80],
      [300, 80],
    ]),
  ).toEqual([
    [255, 255, 0, 255],
    [0, 0, 255, 255],
    [0, 170, 0, 255],
    [0, 170, 0, 255],
  ]);
  await captureSlide(page, info, 2665);
});

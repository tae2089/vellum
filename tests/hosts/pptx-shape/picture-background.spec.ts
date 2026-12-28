import { expect, test } from "@playwright/test";
import { captureSlide, fill, openSlide } from "../pptx-table-fixture";
import { pixels } from "./shape-fixture";

test("#2865 picture background is visible in crop margins and transparent pixels", async ({
  page,
}, info) => {
  const png = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = c.height = 8;
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("No fixture canvas");
    ctx.fillStyle = "#c00000";
    ctx.fillRect(0, 0, 4, 8);
    return c.toDataURL().split(",")[1] ?? "";
  });
  const xml = `<p:pic><p:blipFill><a:blip r:embed="r1"/><a:srcRect l="-50000" r="-50000"/></p:blipFill><p:spPr><a:xfrm><a:off x="508000" y="508000"/><a:ext cx="2540000" cy="1016000"/></a:xfrm><a:prstGeom prst="rect"/>${fill("FFFF00")}</p:spPr></p:pic>`;
  const canvas = await openSlide(page, xml, {
    "ppt/media/tex.png": Buffer.from(png, "base64"),
    "ppt/slides/_rels/slide1.xml.rels": Buffer.from(
      '<Relationships><Relationship Id="r1" Target="../media/tex.png"/></Relationships>',
    ),
  });
  const yellow = [255, 255, 0, 255];
  expect(
    await canvas.evaluate(pixels, [
      [60, 80],
      [110, 80],
      [170, 80],
      [220, 80],
      [260, 80],
    ]),
  ).toEqual([yellow, [192, 0, 0, 255], yellow, yellow, [255, 255, 255, 255]]);
  await captureSlide(page, info, 2865);
});

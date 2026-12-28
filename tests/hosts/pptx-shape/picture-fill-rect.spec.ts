import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { pixels } from "./shape-fixture";

test("#2864 leaves the picture frame margins defined by fillRect", async ({ page }, info) => {
  const png = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = c.height = 8;
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing fixture canvas");
    ctx.fillStyle = "#c00000";
    ctx.fillRect(0, 0, 8, 8);
    return c.toDataURL().split(",")[1] ?? "";
  });
  const xml =
    '<p:pic><p:blipFill><a:blip r:embed="r1"/><a:stretch><a:fillRect l="20000" r="20000"/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="508000" y="508000"/><a:ext cx="2540000" cy="1016000"/></a:xfrm><a:prstGeom prst="rect"/></p:spPr></p:pic>';
  const canvas = await openSlide(page, xml, {
    "ppt/media/tex.png": Buffer.from(png, "base64"),
    "ppt/slides/_rels/slide1.xml.rels": Buffer.from(
      '<Relationships><Relationship Id="r1" Target="../media/tex.png"/></Relationships>',
    ),
  });
  expect(
    await canvas.evaluate(pixels, [
      [60, 80],
      [100, 80],
      [180, 80],
      [220, 80],
    ]),
  ).toEqual([
    [255, 255, 255, 255],
    [192, 0, 0, 255],
    [192, 0, 0, 255],
    [255, 255, 255, 255],
  ]);
  await captureSlide(page, info, 2864);
});

import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { pixels } from "./shape-fixture";

test("#3746 a different bitmap is visible through a clipped picture's transparent pixels", async ({
  page,
}, info) => {
  const [front, back] = await page.evaluate(() =>
    [false, true].map((background) => {
      const c = document.createElement("canvas");
      c.width = c.height = 32;
      const ctx = c.getContext("2d");
      if (!ctx) throw new Error("No canvas");
      ctx.fillStyle = background ? "#8822AA" : "#33996A";
      ctx.fillRect(background ? 0 : 16, 0, background ? 32 : 16, 32);
      return c.toDataURL().split(",")[1] ?? "";
    }),
  );
  const pic =
    '<p:pic><p:blipFill><a:blip r:embed="front"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="508000" y="508000"/><a:ext cx="2540000" cy="1524000"/></a:xfrm><a:prstGeom prst="ellipse"/><a:blipFill><a:blip r:embed="back"/><a:stretch><a:fillRect l="20000"/></a:stretch></a:blipFill></p:spPr></p:pic>';
  const canvas = await openSlide(page, pic, {
    "ppt/media/front.png": Buffer.from(front ?? "", "base64"),
    "ppt/media/back.png": Buffer.from(back ?? "", "base64"),
    "ppt/slides/_rels/slide1.xml.rels": Buffer.from(
      '<Relationships><Relationship Id="front" Target="../media/front.png"/><Relationship Id="back" Target="../media/back.png"/></Relationships>',
    ),
  });
  expect(
    await canvas.evaluate(pixels, [
      [108, 100],
      [182, 100],
      [61, 100],
      [88, 42],
    ]),
  ).toEqual([
    [136, 34, 170, 255],
    [51, 153, 106, 255],
    [255, 255, 255, 255],
    [255, 255, 255, 255],
  ]);
  await captureSlide(page, info, 3746);
});

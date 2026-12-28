import { expect, test } from "@playwright/test";
import { captureSlide, fill, openSlide } from "../pptx-table-fixture";
import { pixels, shape } from "./shape-fixture";

test("#2576 background fill covers shapes beneath it without painting outside its own path", async ({
  page,
}, info) => {
  const under = shape(40, 40, fill("CC0033"), "rect", 280, 140);
  const mask = shape(90, 55, "<a:noFill/>", "ellipse", 180, 110).replace(
    "<p:sp>",
    '<p:sp useBgFill="1">',
  );
  const bg =
    '<p:bg><p:bgPr><a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="AAEE99"/></a:gs><a:gs pos="100000"><a:srgbClr val="22BBCC"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill></p:bgPr></p:bg>';
  const canvas = await openSlide(page, under + mask, undefined, bg);
  const sample = await canvas.evaluate(pixels, [
    [180, 110],
    [180, 20],
    [95, 60],
    [65, 90],
  ]);
  expect(sample[0]?.every((channel, i) => Math.abs(channel - (sample[1]?.[i] ?? 0)) <= 1)).toBe(
    true,
  );
  expect(sample[2]).toEqual([204, 0, 51, 255]);
  expect(sample[3]).toEqual([204, 0, 51, 255]);
  await captureSlide(page, info, 2576);
});

test("#2576 background-fill shapes sample the loaded slide image", async ({ page }) => {
  const image = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 72;
    c.height = 40;
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("No canvas context");
    ctx.fillStyle = "#00aa88";
    ctx.fillRect(0, 0, 36, 40);
    ctx.fillStyle = "#6622cc";
    ctx.fillRect(36, 0, 36, 40);
    return c.toDataURL().split(",")[1] ?? "";
  });
  const under = shape(60, 40, fill("CC0033"), "rect", 300, 150);
  const mask = shape(90, 55, "", "rect", 240, 110).replace("<p:sp>", '<p:sp useBgFill="true">');
  const canvas = await openSlide(
    page,
    under + mask,
    {
      "ppt/media/bg.png": Buffer.from(image, "base64"),
      "ppt/slides/_rels/slide1.xml.rels": Buffer.from(
        '<Relationships><Relationship Id="bg" Target="../media/bg.png"/></Relationships>',
      ),
    },
    '<p:bg><p:bgPr><a:blipFill><a:blip r:embed="bg"/><a:stretch><a:fillRect/></a:stretch></a:blipFill></p:bgPr></p:bg>',
  );
  const sample = await canvas.evaluate(pixels, [
    [310, 100],
    [310, 15],
    [345, 100],
  ]);
  expect(sample).toEqual([
    [0, 170, 136, 255],
    [0, 170, 136, 255],
    [204, 0, 51, 255],
  ]);
});

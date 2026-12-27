import { expect, test } from "@playwright/test";
import { colors, transform } from "./pptx-shape-fixture";
import { captureSlide, openSlide } from "./pptx-table-fixture";

test("PPTX picture color corrections remain local to each picture #2452", async ({
  page: p,
}, info) => {
  const image = await p.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 8;
    c.height = 8;
    const ctx = c.getContext("2d");
    if (!ctx) return "";
    ctx.fillStyle = "#ff0000";
    ctx.fillRect(0, 0, 8, 8);
    return c.toDataURL().split(",")[1];
  });
  const files = {
    "ppt/slides/_rels/slide1.xml.rels": Buffer.from(
      '<Relationships><Relationship Id="rPic" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/fill.png"/></Relationships>',
    ),
    "ppt/media/fill.png": Buffer.from(image, "base64"),
  };
  const slide = [
    "<a:grayscl/>",
    '<a:duotone><a:srgbClr val="0000FF"/><a:srgbClr val="00FF00"/></a:duotone>',
    '<a:lum bright="40000" contrast="-20000"/>',
    "",
  ]
    .map(
      (effect, i) =>
        `<p:pic><p:blipFill><a:blip r:embed="rPic">${effect}</a:blip><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${transform(20 + i * 170, 40, 120, 120)}<a:prstGeom prst="rect"/></p:spPr></p:pic>`,
    )
    .join("");
  const canvas = await openSlide(p, slide, files);
  await captureSlide(p, info, 2452);
  const [gray, duo, light, original] = await colors(canvas, [
    [80, 80],
    [250, 80],
    [420, 80],
    [590, 80],
  ]);
  expect(new Set(gray).size).toBe(1);
  expect(gray[0]).toBeGreaterThan(0);
  expect(duo[0]).toBe(0);
  expect(duo[1]).toBeGreaterThan(20);
  expect(duo[2]).toBeGreaterThan(100);
  expect(light[1]).toBeGreaterThan(60);
  expect(original).toEqual([255, 0, 0]);
});

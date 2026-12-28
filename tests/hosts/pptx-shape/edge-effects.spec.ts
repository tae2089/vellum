import { expect, test } from "@playwright/test";
import { captureSlide, fill, openSlide } from "../pptx-table-fixture";
import { pixels, shape } from "./shape-fixture";

const glow = '<a:glow rad="152400"><a:srgbClr val="FF1122"/></a:glow>';
const soft = '<a:softEdge rad="152400"/>';
const effects = (value: string) => `<a:effectLst>${value}</a:effectLst>`;
const ph = (idx: number) => `<p:nvPr><p:ph type="pic" idx="${idx}"/></p:nvPr>`;
const spPh = (idx: number) => `<p:nvSpPr>${ph(idx)}</p:nvSpPr>`;
const template = (idx: number, effect: string) =>
  `<p:sp>${spPh(idx)}<p:spPr>${effects(effect)}</p:spPr></p:sp>`;
const layout = `<p:sldLayout><p:cSld><p:spTree>${template(1, glow)}${template(2, soft)}</p:spTree></p:cSld></p:sldLayout>`;
const preset = (x: number, y: number, effect = "", idx?: number) =>
  shape(x, y, fill("44AA77") + effect, "rect", 80, 60).replace(
    "<p:sp>",
    `<p:sp>${idx === undefined ? "" : spPh(idx)}`,
  );
const picture = (x: number, y: number, effect = "", idx?: number) =>
  `<p:pic>${idx === undefined ? "" : `<p:nvPicPr>${ph(idx)}</p:nvPicPr>`}<p:blipFill><a:blip r:embed="pic"/></p:blipFill><p:spPr><a:xfrm><a:off x="${x * 12700}" y="${y * 12700}"/><a:ext cx="1016000" cy="762000"/></a:xfrm><a:prstGeom prst="ellipse"/>${effect}</p:spPr></p:pic>`;

test("#3739 paints direct and inherited glow and soft edges on shapes and pictures", async ({
  page,
}, info) => {
  const image = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 16;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("No canvas");
    ctx.fillStyle = "#4488dd";
    ctx.fillRect(0, 0, 16, 16);
    return canvas.toDataURL().split(",")[1] ?? "";
  });
  const canvas = await openSlide(
    page,
    preset(60, 50, effects(glow)) +
      preset(205, 50, "", 1) +
      preset(350, 50, "<a:effectLst/>", 1) +
      preset(60, 165, effects(soft)) +
      preset(205, 165, "", 2) +
      preset(350, 165) +
      picture(60, 285, effects(glow)) +
      picture(205, 285, "", 2) +
      picture(350, 285),
    {
      "ppt/slides/_rels/slide1.xml.rels": Buffer.from(
        '<Relationships><Relationship Id="layout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="pic" Target="../media/picture.png"/></Relationships>',
      ),
      "ppt/slideLayouts/slideLayout1.xml": Buffer.from(layout),
      "ppt/media/picture.png": Buffer.from(image, "base64"),
    },
  );
  const points: [number, number][] = [
    [55, 78],
    [200, 78],
    [345, 78],
    [63, 195],
    [208, 195],
    [353, 195],
    [95, 195],
    [55, 315],
    [203, 287],
    [210, 315],
    [245, 315],
    [355, 315],
  ];
  const result = await canvas.evaluate(pixels, points);
  for (const index of [0, 1, 7]) {
    expect(result[index]?.[1]).toBeLessThan(245);
    expect(result[index]?.[0]).toBeGreaterThan(245);
  }
  for (const index of [2, 8]) expect(result[index]).toEqual([255, 255, 255, 255]);
  for (const index of [3, 4, 9]) expect(result[index]?.[0]).toBeGreaterThan(140);
  for (const index of [5, 6]) expect(result[index]).toEqual([68, 170, 119, 255]);
  for (const index of [10, 11]) expect(result[index]).toEqual([68, 136, 221, 255]);
  await expect(page.getByTestId("document-warnings-toggle")).toHaveCount(0);
  await captureSlide(page, info, 3739);
});

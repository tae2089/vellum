import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { pixels, shape } from "./shape-fixture";

const effect = '<p:style><a:effectRef idx="1"/></p:style>';
const fill = (color: string, alpha = 100000) =>
  `<a:solidFill><a:srgbClr val="${color}"><a:alpha val="${alpha}"/></a:srgbClr></a:solidFill>`;
const addShadow = (xml: string) => xml.replace("</p:sp>", `${effect}</p:sp>`);
const theme = Buffer.from(
  '<a:theme><a:themeElements><a:fmtScheme><a:effectStyleLst><a:effectStyle><a:effectLst><a:outerShdw dist="457200" dir="2700000"><a:srgbClr val="D00020"/></a:outerShdw></a:effectLst></a:effectStyle></a:effectStyleLst></a:fmtScheme></a:themeElements></a:theme>',
);
const files = { "ppt/theme/theme1.xml": theme };
const polygon = (x: number, y: number, w: number, h: number) =>
  `<a:path w="180" h="130" stroke="0"><a:moveTo><a:pt x="${x}" y="${y}"/></a:moveTo><a:lnTo><a:pt x="${x + w}" y="${y}"/></a:lnTo><a:lnTo><a:pt x="${x + w}" y="${y + h}"/></a:lnTo><a:lnTo><a:pt x="${x}" y="${y + h}"/></a:lnTo><a:close/></a:path>`;

function compare(samples: number[][]) {
  for (let i = 0; i < samples.length; i += 2) {
    const actual = samples[i];
    const control = samples[i + 1];
    expect(actual?.every((v, channel) => Math.abs(v - (control?.[channel] ?? 0)) <= 2)).toBe(true);
  }
}

test("#3488 a translucent outline stays equally dark on both sides with a shadow", async ({
  page,
}, info) => {
  const paint = `${fill("FFFFFF")}<a:ln w="254000">${fill("000000", 50000)}</a:ln>`;
  const canvas = await openSlide(
    page,
    addShadow(shape(60, 55, paint, "rect", 145, 110)) + shape(350, 55, paint, "rect", 145, 110),
    files,
  );
  compare(
    await canvas.evaluate(pixels, [
      [110, 49],
      [400, 49],
      [110, 61],
      [400, 61],
      [54, 100],
      [344, 100],
      [66, 100],
      [356, 100],
    ]),
  );
  // Keep the actual shadow after removing duplicate outline paint.
  expect((await canvas.evaluate(pixels, [[217, 130]]))[0]?.[1]).toBeLessThan(100);
  await captureSlide(page, info, 3488);
});

test("#3488 overlap inside a translucent custom shape does not contain its shadow", async ({
  page,
}) => {
  const geom = `<a:custGeom><a:pathLst>${polygon(0, 0, 105, 78)}${polygon(60, 37, 105, 78)}</a:pathLst></a:custGeom>`;
  const box = (x: number) =>
    shape(x, 65, `${geom}${fill("68A6D6", 50000)}`, "rect", 180, 130).replace(
      '<a:prstGeom prst="rect"/>',
      "",
    );
  const canvas = await openSlide(page, addShadow(box(65)) + box(355), files);
  compare(
    await canvas.evaluate(pixels, [
      [145, 115],
      [435, 115],
      [152, 131],
      [442, 131],
      [155, 119],
      [445, 119],
      [115, 100],
      [405, 100],
    ]),
  );
  expect((await canvas.evaluate(pixels, [[235, 177]]))[0]?.[1]).toBeLessThan(220);
});

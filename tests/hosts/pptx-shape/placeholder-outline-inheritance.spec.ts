import { expect, test } from "@playwright/test";
import { captureSlide, fill, openSlide } from "../pptx-table-fixture";
import { pixels, shape } from "./shape-fixture";

test("#3380 width-only placeholder override keeps colored dashes and the layout shadow", async ({
  page,
}, info) => {
  const nv = '<p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>';
  const shadow =
    '<a:effectStyleLst><a:effectStyle><a:effectLst><a:outerShdw dist="152400"><a:srgbClr val="303030"/></a:outerShdw></a:effectLst></a:effectStyle></a:effectStyleLst>';
  const style = '<p:style><a:effectRef idx="1"/></p:style>';
  const template = `<p:sldLayout><p:cSld><p:spTree><p:sp>${nv}<p:spPr>${fill("EECCBB")}<a:ln w="38100">${fill("CC0033")}<a:prstDash val="dash"/></a:ln></p:spPr>${style}</p:sp></p:spTree></p:cSld></p:sldLayout>`;
  const xml = shape(40, 40, '<a:ln w="63500"/>', "rect", 120, 90).replace("<p:sp>", `<p:sp>${nv}`);
  const canvas = await openSlide(page, xml, {
    "ppt/slides/_rels/slide1.xml.rels": Buffer.from(
      '<Relationships><Relationship Id="layout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>',
    ),
    "ppt/slideLayouts/slideLayout1.xml": Buffer.from(template),
    "ppt/theme/theme1.xml": Buffer.from(
      `<a:theme><a:themeElements><a:fmtScheme>${shadow}</a:fmtScheme></a:themeElements></a:theme>`,
    ),
  });
  const red = [204, 0, 51, 255];
  const strokes = await canvas.evaluate(
    pixels,
    Array.from({ length: 25 }, (_, i) => [46 + 4 * i, 40]),
  );
  const painted = strokes.filter((rgba) => rgba.every((n, i) => n === red[i])).length;
  expect(painted).toBeGreaterThan(4);
  expect(painted).toBeLessThan(21);
  expect(
    await canvas.evaluate(pixels, [
      [100, 80],
      [169, 80],
      [178, 80],
    ]),
  ).toEqual([
    [238, 204, 187, 255],
    [48, 48, 48, 255],
    [255, 255, 255, 255],
  ]);
  await captureSlide(page, info, 3380);
});

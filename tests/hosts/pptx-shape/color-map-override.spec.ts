import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { pixels, shape } from "./shape-fixture";

test("#2481 slide color map changes background, text, and accents in the same slide", async ({
  page,
}, info) => {
  const themed = (key: string) => `<a:solidFill><a:schemeClr val="${key}"/></a:solidFill>`;
  const rect = shape(40, 40, themed("accent1"));
  const label = shape(160, 40, "", "rect", 150).replace(
    "</p:sp>",
    `<p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="3500">${themed("tx1")}</a:rPr><a:t>WHITE</a:t></a:r></a:p></p:txBody></p:sp>`,
  );
  const xml = `<p:sld><p:cSld><p:bg><p:bgPr>${themed("bg1")}</p:bgPr></p:bg><p:spTree>${rect}${label}</p:spTree></p:cSld><p:clrMapOvr><a:overrideClrMapping bg1="dk1" tx1="lt1" accent1="accent2"/></p:clrMapOvr></p:sld>`;
  const files = {
    "ppt/slides/slide1.xml": Buffer.from(xml),
    "ppt/theme/theme1.xml": Buffer.from(
      '<a:theme><a:themeElements><a:clrScheme><a:dk1><a:srgbClr val="000000"/></a:dk1><a:accent2><a:srgbClr val="C00000"/></a:accent2></a:clrScheme></a:themeElements></a:theme>',
    ),
  };
  const canvas = await openSlide(page, "", files);
  expect(
    await canvas.evaluate(pixels, [
      [25, 25],
      [80, 80],
    ]),
  ).toEqual([
    [0, 0, 0, 255],
    [192, 0, 0, 255],
  ]);
  const whiteInk = await canvas.evaluate((c: HTMLCanvasElement) => {
    const s = c.width / 720;
    const data = c.getContext("2d")?.getImageData(162 * s, 42 * s, 150 * s, 55 * s).data;
    let n = 0;
    for (let i = 0; data && i < data.length; i += 4) if ((data[i] ?? 0) > 240) n++;
    return n;
  });
  expect(whiteInk).toBeGreaterThan(40);
  await captureSlide(page, info, 2481);
});

import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";

test("#2521 PPTX scheme fills use the slide theme on actual chart pixels", async ({
  page,
}, info) => {
  const frame =
    '<p:graphicFrame><p:xfrm><a:off x="508000" y="508000"/><a:ext cx="5080000" cy="3048000"/></p:xfrm><a:graphic><a:graphicData><c:chart r:id="r1"/></a:graphicData></a:graphic></p:graphicFrame>';
  const chart =
    '<c:chartSpace><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:spPr><a:solidFill><a:schemeClr val="accent2"/></a:solidFill></c:spPr><c:cat><c:strLit><c:pt idx="0"><c:v>A</c:v></c:pt><c:pt idx="1"><c:v>B</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:pt idx="0"><c:v>8</c:v></c:pt><c:pt idx="1"><c:v>4</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>';
  const canvas = await openSlide(page, frame, {
    "ppt/slides/_rels/slide1.xml.rels": Buffer.from(
      '<Relationships><Relationship Id="r1" Target="../charts/chart1.xml"/></Relationships>',
    ),
    "ppt/charts/chart1.xml": Buffer.from(chart),
    "ppt/theme/theme1.xml": Buffer.from(
      '<a:theme><a:themeElements><a:clrScheme><a:accent2><a:srgbClr val="C00000"/></a:accent2></a:clrScheme></a:themeElements></a:theme>',
    ),
  });
  const paintedArea = await canvas.evaluate((c: HTMLCanvasElement) => {
    const scale = c.width / 720;
    const pixels = c
      .getContext("2d")
      ?.getImageData(40 * scale, 40 * scale, 400 * scale, 240 * scale).data;
    let count = 0;
    for (let i = 0; pixels && i < pixels.length; i += 4)
      if (pixels[i] === 192 && pixels[i + 1] === 0 && pixels[i + 2] === 0) count++;
    return count / (scale * scale);
  });
  expect(paintedArea).toBeGreaterThan(300);
  await captureSlide(page, info, 2521);
});

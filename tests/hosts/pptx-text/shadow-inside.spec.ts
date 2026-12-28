import { expect, type Locator, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";

const EMU = 12700;
const solid = (color: string) => `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill>`;
const shape = (x: number, geom: string, dash: string) =>
  `<p:sp><p:spPr><a:xfrm><a:off x="${x * EMU}" y="${60 * EMU}"/><a:ext cx="${200 * EMU}" cy="${200 * EMU}"/></a:xfrm>${geom}${solid("FFFFFF")}<a:ln w="101600">${solid("111111")}<a:prstDash val="${dash}"/></a:ln></p:spPr><p:style><a:effectRef idx="1"><a:srgbClr val="FF0000"/></a:effectRef></p:style></p:sp>`;

/** Red pixels in a region of the slide given in points. */
const red = (canvas: Locator, region: number[]) =>
  canvas.evaluate((c: HTMLCanvasElement, [x = 0, y = 0, w = 0, h = 0]) => {
    const scale = c.width / 720;
    const data = c.getContext("2d")?.getImageData(x * scale, y * scale, w * scale, h * scale).data;
    let count = 0;
    for (let i = 0; i < (data?.length ?? 0); i += 4) {
      if ((data?.[i] ?? 0) > 200 && (data?.[i + 1] ?? 255) < 80) count += 1;
    }
    return count;
  }, region);

test("PPTX outline shadow stays outside a filled shape #2749", async ({ page: p }, info) => {
  const effect =
    '<a:effectStyle><a:effectLst><a:outerShdw blurRad="0" dist="152400" dir="2700000"><a:srgbClr val="FF0000"/></a:outerShdw></a:effectLst></a:effectStyle>';
  const theme = `<a:theme><a:themeElements><a:fmtScheme><a:effectStyleLst>${effect}</a:effectStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
  const rect = '<a:prstGeom prst="rect"/>';
  const custom =
    '<a:custGeom><a:pathLst><a:path w="10" h="10"><a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:lnTo><a:pt x="10" y="0"/></a:lnTo><a:lnTo><a:pt x="10" y="10"/></a:lnTo><a:lnTo><a:pt x="0" y="10"/></a:lnTo><a:close/></a:path></a:pathLst></a:custGeom>';
  const canvas = await openSlide(
    p,
    shape(20, rect, "solid") + shape(260, rect, "dash") + shape(500, custom, "solid"),
    { "ppt/theme/theme1.xml": theme },
  );
  await captureSlide(p, info, 2749);
  for (const x of [20, 260, 500]) {
    expect(await red(canvas, [x + 6, 66, 188, 188]), `inside ${x}`).toBe(0);
    expect(await red(canvas, [x + 205, 80, 10, 160]), `outside ${x}`).toBeGreaterThan(20);
  }
});

import { expect, type Locator, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";

const EMU = 12700;
const half = (color: string) =>
  `<a:solidFill><a:srgbClr val="${color}"><a:alpha val="50000"/></a:srgbClr></a:solidFill>`;
const shape = (x: number, geom: string, paint: string) =>
  `<p:sp><p:spPr><a:xfrm><a:off x="${x * EMU}" y="${60 * EMU}"/><a:ext cx="${200 * EMU}" cy="${200 * EMU}"/></a:xfrm>${geom}${paint}</p:spPr><p:style><a:effectRef idx="1"><a:srgbClr val="FF0000"/></a:effectRef></p:style></p:sp>`;
const box = (from: number, to: number) =>
  `<a:path w="10" h="10"><a:moveTo><a:pt x="${from}" y="${from}"/></a:moveTo><a:lnTo><a:pt x="${to}" y="${from}"/></a:lnTo><a:lnTo><a:pt x="${to}" y="${to}"/></a:lnTo><a:lnTo><a:pt x="${from}" y="${to}"/></a:lnTo><a:close/></a:path>`;

/** The red and green of one pixel, given in points of the slide. */
const pixel = (canvas: Locator, at: number[]) =>
  canvas.evaluate((c: HTMLCanvasElement, [x = 0, y = 0]) => {
    const scale = c.width / 720;
    const data = c.getContext("2d")?.getImageData(x * scale, y * scale, 1, 1).data;
    return [data?.[0] ?? 0, data?.[1] ?? 0];
  }, at);

test("PPTX shadowed shape keeps a translucent line even and overlaps clean #3488", async ({
  page: p,
}, info) => {
  const effect =
    '<a:effectStyle><a:effectLst><a:outerShdw blurRad="0" dist="152400" dir="2700000"><a:srgbClr val="FF0000"/></a:outerShdw></a:effectLst></a:effectStyle>';
  const theme = `<a:theme><a:themeElements><a:fmtScheme><a:effectStyleLst>${effect}</a:effectStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
  const lined = `<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:ln w="254000">${half("000000")}</a:ln>`;
  const overlap = `<a:custGeom><a:pathLst>${box(0, 7)}${box(3, 10)}</a:pathLst></a:custGeom>`;
  const canvas = await openSlide(
    p,
    shape(40, '<a:prstGeom prst="rect"/>', lined) + shape(400, overlap, half("FFFFFF")),
    { "ppt/theme/theme1.xml": theme },
  );
  await captureSlide(p, info, 3488);
  // The top line: its outer half and its inner half have the same gray.
  const [outer = 0] = await pixel(canvas, [140, 55]);
  const [inner = 0] = await pixel(canvas, [140, 65]);
  expect(Math.abs(outer - inner)).toBeLessThan(6);
  // The outer half of the bottom line, where the shadow would fall, matches its top (#3738).
  const [bottom = 0, bottomGreen = 0] = await pixel(canvas, [140, 265]);
  expect(Math.abs(bottom - outer)).toBeLessThan(6);
  expect(Math.abs(bottomGreen - outer)).toBeLessThan(6);
  // The middle of the overlap is white, with no shadow showing through.
  const [, green = 0] = await pixel(canvas, [500, 160]);
  expect(green).toBeGreaterThan(245);
});

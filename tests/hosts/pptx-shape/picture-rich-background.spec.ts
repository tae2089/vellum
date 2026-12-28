import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { pixels } from "./shape-fixture";

test("#3457 shows gradient and pattern through transparent pixels without changing opaque pixels", async ({
  page,
}, info) => {
  const png = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = c.height = 32;
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing canvas");
    ctx.fillStyle = "#119966";
    ctx.fillRect(16, 0, 16, 32);
    return c.toDataURL().split(",")[1] ?? "";
  });
  const pic = (x: number, paint: string) =>
    `<p:pic><p:blipFill><a:blip r:embed="picture"/></p:blipFill><p:spPr><a:xfrm><a:off x="${x * 12700}" y="508000"/><a:ext cx="2540000" cy="1270000"/></a:xfrm><a:prstGeom prst="rect"/>${paint}</p:spPr></p:pic>`;
  const gradient =
    '<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="100000"><a:srgbClr val="FFFF00"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill>';
  const pattern =
    '<a:pattFill prst="horz"><a:fgClr><a:srgbClr val="0000FF"/></a:fgClr><a:bgClr><a:srgbClr val="FFFFFF"/></a:bgClr></a:pattFill>';
  const canvas = await openSlide(page, pic(40, gradient) + pic(300, pattern), {
    "ppt/media/picture.png": Buffer.from(png, "base64"),
    "ppt/slides/_rels/slide1.xml.rels": Buffer.from(
      '<Relationships><Relationship Id="picture" Target="../media/picture.png"/></Relationships>',
    ),
  });
  const [left, right, opaqueA, opaqueB] = await canvas.evaluate(pixels, [
    [50, 80],
    [125, 80],
    [185, 80],
    [455, 80],
  ]);
  expect((right?.[1] ?? 0) - (left?.[1] ?? 0)).toBeGreaterThan(70);
  expect([opaqueA, opaqueB]).toEqual([
    [17, 153, 102, 255],
    [17, 153, 102, 255],
  ]);
  const stripe = await canvas.evaluate(
    pixels,
    Array.from({ length: 72 }, (_, i) => [335, 50 + i]),
  );
  expect(stripe.some(([r, , b]) => (r ?? 255) < 30 && (b ?? 0) > 230)).toBe(true);
  expect(stripe.some(([r, g, b]) => [r, g, b].every((v) => (v ?? 0) > 230))).toBe(true);
  await captureSlide(page, info, 3457);
});

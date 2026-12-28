import { expect, test } from "@playwright/test";
import { captureSlide, fill, openSlide } from "../pptx-table-fixture";
import { pixels, shape } from "./shape-fixture";

test("#2763 layout ellipse paint is inherited but explicit noFill stays transparent", async ({
  page,
}, info) => {
  const nv = '<p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>';
  const ancestor = `<p:sldLayout><p:cSld><p:spTree><p:sp>${nv}<p:spPr><a:prstGeom prst="ellipse"/>${fill("FFAABB")}<a:ln w="50800">${fill("FF0000")}</a:ln></p:spPr></p:sp></p:spTree></p:cSld></p:sldLayout>`;
  const ph = (x: number, direct: string) =>
    shape(x, 40, direct, "rect", 140, 120)
      .replace('<a:prstGeom prst="rect"/>', "")
      .replace("<p:sp>", `<p:sp>${nv}`)
      .replace(
        "</p:sp>",
        "<p:txBody><a:p><a:r><a:t>Placeholder</a:t></a:r></a:p></p:txBody></p:sp>",
      );
  const canvas = await openSlide(page, ph(40, "") + ph(225, "<a:noFill/>"), {
    "ppt/slideLayouts/slideLayout1.xml": Buffer.from(ancestor),
    "ppt/slides/_rels/slide1.xml.rels": Buffer.from(
      '<Relationships><Relationship Id="layout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>',
    ),
  });
  const colors = await canvas.evaluate(pixels, [
    [110, 100],
    [45, 45],
    [110, 40],
    [295, 100],
    [295, 40],
  ]);
  expect(colors).toEqual([
    [255, 170, 187, 255],
    [255, 255, 255, 255],
    [255, 0, 0, 255],
    [255, 255, 255, 255],
    [255, 0, 0, 255],
  ]);
  await captureSlide(page, info, 2763);
});

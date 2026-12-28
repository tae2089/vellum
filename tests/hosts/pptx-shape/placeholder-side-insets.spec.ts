import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { shape } from "./shape-fixture";

test("#3456 a slide placeholder's left inset does not erase its inherited top inset", async ({
  page,
}, info) => {
  const nv = '<p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>';
  const layout = `<p:sldLayout><p:cSld><p:spTree><p:sp>${nv}<p:txBody><a:bodyPr tIns="406400"/></p:txBody></p:sp></p:spTree></p:cSld></p:sldLayout>`;
  const ph = (x: number, inset: string) =>
    shape(x, 40, "", "rect", 200, 160)
      .replace("<p:sp>", `<p:sp>${nv}`)
      .replace(
        "</p:sp>",
        `<p:txBody><a:bodyPr ${inset}/><a:p><a:r><a:rPr sz="2400"/><a:t>Inset text</a:t></a:r></a:p></p:txBody></p:sp>`,
      );
  const canvas = await openSlide(
    page,
    ph(40, 'lIns="127000"') + ph(290, 'lIns="127000" tIns="76200"'),
    {
      "ppt/slides/_rels/slide1.xml.rels": Buffer.from(
        '<Relationships><Relationship Id="layout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>',
      ),
      "ppt/slideLayouts/slideLayout1.xml": Buffer.from(layout),
    },
  );
  const [inheritedY, explicitY] = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing slide context");
    const scale = c.width / 720;
    return [40, 290].map((x) => {
      const img = ctx.getImageData(x * scale, 40 * scale, 180 * scale, 100 * scale);
      const i = img.data.findIndex((v, index) => index % 4 === 0 && v < 100);
      return i < 0 ? -1 : Math.floor(i / (img.width * 4)) / scale;
    });
  });
  expect(explicitY).toBeGreaterThan(0);
  expect((inheritedY ?? 0) - (explicitY ?? 0)).toBeGreaterThan(20);
  await captureSlide(page, info, 3456);
});

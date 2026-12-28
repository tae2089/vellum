import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { shape } from "./shape-fixture";

test("#2764 layout placeholder is vertical while an explicit horizontal override wins", async ({
  page,
}, info) => {
  const nv = '<p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>';
  const text = (vert: string) =>
    `<p:txBody><a:bodyPr ${vert}/><a:p><a:r><a:rPr sz="2700"/><a:t>VERTICAL</a:t></a:r></a:p></p:txBody>`;
  const place = (x: number, vert: string) =>
    shape(x, 40, "", "rect", 200, 200)
      .replace("<p:sp>", `<p:sp>${nv}`)
      .replace("</p:sp>", `${text(vert)}</p:sp>`);
  const layout = `<p:sldLayout><p:cSld><p:spTree><p:sp>${nv}<p:txBody><a:bodyPr vert="vert"/></p:txBody></p:sp></p:spTree></p:cSld></p:sldLayout>`;
  const files = {
    "ppt/slides/_rels/slide1.xml.rels": Buffer.from(
      '<Relationships><Relationship Id="layout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>',
    ),
    "ppt/slideLayouts/slideLayout1.xml": Buffer.from(layout),
  };
  const canvas = await openSlide(page, place(40, "") + place(280, 'vert="horz"'), files);
  const bounds = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing slide context");
    const s = c.width / 720;
    return [40, 280].map((x) => {
      const img = ctx.getImageData(x * s, 40 * s, 200 * s, 200 * s);
      let l = img.width,
        t = img.height,
        r = 0,
        b = 0;
      for (let j = 0; j < img.data.length; j += 4)
        if ((img.data[j] ?? 255) < 90) {
          const col = (j / 4) % img.width;
          const row = Math.floor(j / 4 / img.width);
          l = Math.min(l, col);
          t = Math.min(t, row);
          r = Math.max(r, col);
          b = Math.max(b, row);
        }
      return [r - l, b - t];
    });
  });
  expect(bounds[0]?.[1] ?? 0).toBeGreaterThan(2 * (bounds[0]?.[0] ?? 0));
  expect(bounds[1]?.[0] ?? 0).toBeGreaterThan(2 * (bounds[1]?.[1] ?? 0));
  await captureSlide(page, info, 2764);
});

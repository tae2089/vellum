import { expect, test } from "@playwright/test";
import { transform } from "./pptx-shape-fixture";
import { openSlide } from "./pptx-table-fixture";

function box(x: number, y: number, text: string, body = "", paragraph = "", child = "") {
  return `<p:sp><p:spPr>${transform(x, y, 190, 130)}<a:ln><a:solidFill><a:srgbClr val="AAAAAA"/></a:solidFill></a:ln></p:spPr><p:txBody><a:bodyPr lIns="0" rIns="0" tIns="0" bIns="0" anchor="ctr" ${body}>${child}</a:bodyPr><a:p><a:pPr ${paragraph}/><a:r><a:rPr sz="2400"/><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
}
test("PPTX body centering, text-only rotation, stacked WordArt, upward arch and distributed letters #2456", async ({
  page: p,
}, info) => {
  await p.addInitScript(() => {
    const proto = CanvasRenderingContext2D.prototype;
    const original = proto.fillText;
    proto.fillText = function (text, x, y, max) {
      const matrix = this.getTransform();
      const scale = this.canvas.width / 720;
      const center = matrix.transformPoint({ x: x + this.measureText(text).width / 2, y });
      const records = JSON.parse(this.canvas.dataset.glyphs ?? "{}");
      records[text] = {
        x: center.x / scale,
        y: center.y / scale,
        angle: Math.atan2(matrix.b, matrix.a),
      };
      this.canvas.dataset.glyphs = JSON.stringify(records);
      original.call(this, text, x, y, max);
    };
  });
  const canvas = await openSlide(
    p,
    [
      box(20, 20, "Center", 'anchorCtr="1"'),
      box(245, 20, "Turn", 'rot="5400000" anchorCtr="1"'),
      box(470, 20, "XYZ", 'vert="wordArtVert" anchorCtr="1"'),
      box(20, 200, "CURVE", "", "", '<a:prstTxWarp prst="textArchUp"/>'),
      box(245, 200, "ABF", "", 'algn="dist"'),
    ].join(""),
  );
  const at = await canvas.evaluate((el: HTMLCanvasElement) =>
    JSON.parse(el.dataset.glyphs ?? "{}"),
  );
  expect(at.Center.x).toBeCloseTo(115, 0);
  expect(at.Turn.angle).toBeCloseTo(Math.PI / 2, 2);
  expect(at.X.x).toBeCloseTo(at.Z.x, 0);
  expect(at.Z.y - at.X.y).toBeGreaterThan(40);
  expect(at.C.y - at.R.y).toBeGreaterThan(15);
  expect(at.E.angle).toBeGreaterThan(0.2);
  expect(at.C.angle).toBeLessThan(-0.2);
  expect(at.F.x - at.A.x).toBeGreaterThan(160);
  if (process.env.VELLUM_EVIDENCE && info.project.name === "wc-chromium")
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2456.png` });
});

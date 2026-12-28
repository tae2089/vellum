import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";

test("PPTX vertical text stays inside an ellipse and a triangle #3462", async ({
  page: p,
}, info) => {
  const shape = (x: number, prst: string) =>
    textBox(x, 40, 160, 240, para(run("가나다라마바", 'sz="2000"')))
      .replace("</a:xfrm>", `</a:xfrm><a:prstGeom prst="${prst}"/>`)
      .replace("<a:bodyPr/>", '<a:bodyPr vert="eaVert"/>');
  const canvas = await openSlide(p, shape(40, "ellipse") + shape(260, "triangle"));
  await captureSlide(p, info, 3462);
  const ellipse = await ink(canvas, [40, 40, 160, 240]);
  expect(ellipse.count).toBeGreaterThan(50);
  expect(ellipse.right).toBeLessThan(40 + 160 - 18);
  expect(ellipse.top).toBeGreaterThan(40 + 30);
  const triangle = await ink(canvas, [260, 40, 160, 240]);
  expect(triangle.top).toBeGreaterThan(40 + 115);
  expect(triangle.right).toBeLessThan(260 + 125);
});

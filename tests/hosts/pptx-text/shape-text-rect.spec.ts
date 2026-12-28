import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";

test("PPTX shape text stays inside the outline #2740", async ({ page: p }, info) => {
  const lines = para(run("HHHH HHHH HHHH"));
  const shape = (x: number, prst: string) =>
    textBox(x, 40, 200, 200, lines).replace("</a:xfrm>", `</a:xfrm><a:prstGeom prst="${prst}"/>`);
  const canvas = await openSlide(
    p,
    shape(20, "triangle") + shape(250, "diamond") + shape(480, "ellipse"),
  );
  await captureSlide(p, info, 2740);
  const triangle = await ink(canvas, [20, 40, 200, 200]);
  expect(triangle.left).toBeGreaterThan(65);
  expect(triangle.top).toBeGreaterThan(135);
  const diamond = await ink(canvas, [250, 40, 200, 200]);
  expect(diamond.left).toBeGreaterThan(295);
  const ellipse = await ink(canvas, [480, 40, 200, 200]);
  expect(ellipse.top).toBeGreaterThan(65);
});

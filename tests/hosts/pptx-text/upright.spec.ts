import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";

test("PPTX upright keeps text level in a turned shape #2575", async ({ page: p }, info) => {
  const box = textBox(150, 150, 400, 80, para(run("HHHHHHHHHH", 'sz="3000"')))
    .replace("<a:xfrm>", '<a:xfrm rot="2700000">')
    .replace("<a:bodyPr/>", '<a:bodyPr upright="1"/>');
  const canvas = await openSlide(p, box);
  await captureSlide(p, info, 2575);
  const all = await ink(canvas, [0, 0, 720, 405]);
  expect(all.bottom - all.top).toBeLessThan(40);
});

import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";

test("PPTX mongolianVert stacks lines from the left #2822", async ({ page: p }, info) => {
  const lines = para(run("HHHHHH")) + para(run("HH"));
  const box = textBox(100, 40, 200, 200, lines).replace(
    "<a:bodyPr/>",
    '<a:bodyPr vert="mongolianVert"/>',
  );
  const canvas = await openSlide(p, box);
  await captureSlide(p, info, 2822);
  const all = await ink(canvas, [100, 40, 200, 200]);
  expect(all.right).toBeLessThan(180);
});

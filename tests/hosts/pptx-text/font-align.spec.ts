import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";

test("PPTX fontAlgn top aligns small text with large text #2559", async ({ page: p }, info) => {
  const line = para(
    run("H", 'sz="6000"') + run("          H", 'sz="1600"'),
    '<a:pPr fontAlgn="t"/>',
  );
  const canvas = await openSlide(p, textBox(40, 40, 400, 120, line));
  await captureSlide(p, info, 2559);
  const large = await ink(canvas, [40, 40, 50, 120]);
  const small = await ink(canvas, [95, 40, 200, 120]);
  expect(Math.abs(small.top - large.top)).toBeLessThan(4);
});

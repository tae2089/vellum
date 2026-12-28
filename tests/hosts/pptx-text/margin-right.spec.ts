import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";

test("PPTX paragraph right margin leaves room on the right #2557", async ({ page: p }, info) => {
  const TEXT = Array(6).fill("HHHH").join(" ");
  const canvas = await openSlide(
    p,
    textBox(40, 40, 300, 150, para(run(TEXT), '<a:pPr marR="1270000"/>')) +
      textBox(380, 40, 300, 150, para(run(TEXT), '<a:pPr marR="1270000" algn="r"/>')),
  );
  await captureSlide(p, info, 2557);
  const left = await ink(canvas, [40, 40, 300, 150]);
  expect(left.right).toBeLessThan(40 + 200);
  expect(left.bottom - left.top).toBeGreaterThan(40);
  const right = await ink(canvas, [380, 44, 300, 24]);
  expect(right.right).toBeLessThan(380 + 195);
  expect(right.right).toBeGreaterThan(380 + 185);
});

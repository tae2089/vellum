import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";

test("PPTX alignment applies when wrapping is off #2739", async ({ page: p }, info) => {
  const box = (y: number, algn: string) =>
    textBox(260, y, 100, 40, para(run("HHHH HHHH HHHH HHHH"), `<a:pPr algn="${algn}"/>`)).replace(
      "<a:bodyPr/>",
      '<a:bodyPr wrap="none"/>',
    );
  const canvas = await openSlide(p, box(40, "l") + box(120, "ctr") + box(200, "r"));
  await captureSlide(p, info, 2739);
  const row = (y: number) => ink(canvas, [0, y, 720, 34]);
  const [left, center, right] = [await row(40), await row(120), await row(200)];
  expect(left.left - 260).toBeCloseTo(8.5, -0.5);
  expect((center.left + center.right) / 2).toBeCloseTo(310, -0.5);
  expect(360 - right.right).toBeCloseTo(8.5, -0.5);
});

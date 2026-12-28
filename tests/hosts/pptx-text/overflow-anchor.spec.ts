import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";

test("PPTX bottom anchored text overflows upward #2458", async ({ page: p }, info) => {
  const lines = ["HHHH", "HHHH", "HHHH", "HHHH", "HHHH"].map((t) => para(run(t))).join("");
  const anchored = textBox(40, 200, 200, 40, lines).replace(
    "<a:bodyPr/>",
    '<a:bodyPr anchor="b"/>',
  );
  const canvas = await openSlide(p, anchored);
  await captureSlide(p, info, 2458);
  const all = await ink(canvas, [40, 60, 200, 320]);
  expect(all.bottom).toBeLessThan(242);
  expect(all.top).toBeLessThan(150);
});

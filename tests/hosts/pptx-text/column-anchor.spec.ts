import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";

test("PPTX columns follow the vertical anchor #2873", async ({ page: p }, info) => {
  const lines = ["HHHH", "HHHH", "HHHH"].map((t) => para(run(t))).join("");
  const box = (x: number, anchor: string) =>
    textBox(x, 40, 200, 300, lines).replace(
      "<a:bodyPr/>",
      `<a:bodyPr numCol="2" anchor="${anchor}"/>`,
    );
  const canvas = await openSlide(p, box(40, "ctr") + box(300, "b"));
  await captureSlide(p, info, 2873);
  const middle = await ink(canvas, [40, 40, 200, 300]);
  expect((middle.top + middle.bottom) / 2).toBeGreaterThan(170);
  expect((middle.top + middle.bottom) / 2).toBeLessThan(210);
  const bottom = await ink(canvas, [300, 40, 200, 300]);
  expect(bottom.bottom).toBeGreaterThan(320);
});

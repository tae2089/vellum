import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";

test("PPTX rtlCol starts in the right column #2558", async ({ page: p }, info) => {
  const lines = ["HHHH", "HHHH"].map((t) => para(run(t))).join("");
  const box = textBox(40, 40, 412, 100, lines).replace(
    "<a:bodyPr/>",
    '<a:bodyPr numCol="2" rtlCol="1"/>',
  );
  const canvas = await openSlide(p, box);
  await captureSlide(p, info, 2558);
  const all = await ink(canvas, [40, 40, 412, 100]);
  expect(all.left).toBeGreaterThan(240);
});

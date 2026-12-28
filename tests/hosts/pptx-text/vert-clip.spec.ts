import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";

test("PPTX clips text that overflows its box #2483", async ({ page: p }, info) => {
  const lines = ["HHHH", "HHHH", "HHHH", "HHHH", "HHHH"].map((t) => para(run(t))).join("");
  const box = textBox(40, 40, 200, 60, lines).replace(
    "<a:bodyPr/>",
    '<a:bodyPr vertOverflow="clip"/>',
  );
  const canvas = await openSlide(p, box);
  await captureSlide(p, info, 2483);
  const all = await ink(canvas, [40, 40, 200, 320]);
  expect(all.count).toBeGreaterThan(0);
  expect(all.bottom).toBeLessThan(102);
});

import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";

test("PPTX lines with tabs keep their alignment #2885", async ({ page: p }, info) => {
  const lines = (algn: string) =>
    ["HHHH", "H\tHHHH"].map((text) => para(run(text), `<a:pPr algn="${algn}"/>`)).join("");
  const canvas = await openSlide(
    p,
    textBox(40, 40, 300, 100, lines("r")) + textBox(380, 40, 300, 100, lines("ctr")),
  );
  await captureSlide(p, info, 2885);
  const row = (x: number, i: number) => ink(canvas, [x, 40 + 3.6 + i * 27 + 1, 300, 24]);
  expect(Math.abs((await row(40, 0)).right - (await row(40, 1)).right)).toBeLessThan(2);
  const tabbed = await row(380, 1);
  expect((tabbed.left + tabbed.right) / 2).toBeCloseTo(530, -0.5);
});

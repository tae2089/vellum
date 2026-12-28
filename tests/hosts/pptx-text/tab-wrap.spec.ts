import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";

test("PPTX lines with tabs wrap inside the text box #2884", async ({ page: p }, info) => {
  const tabs = para(run("HH\tHH\tHH\tHH\tHH\tHH\tHH"));
  const sentence = para(run("HH\tHHHH HHHH HHHH HHHH HHHH HHHH HHHH"));
  const canvas = await openSlide(
    p,
    textBox(40, 40, 320, 100, tabs) + textBox(370, 40, 320, 100, sentence),
  );
  await captureSlide(p, info, 2884);
  for (const x of [40, 370]) {
    const all = await ink(canvas, [x, 40, 328, 120]);
    expect(all.right).toBeLessThan(x + 320);
    expect(all.bottom).toBeGreaterThan(40 + 30);
  }
});

import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";

test("PPTX line spacing written as 200% #2695", async ({ page: p }, info) => {
  const lines = (val: string) =>
    ["HHHH", "HHHH"]
      .map((t) => para(run(t), `<a:pPr><a:lnSpc><a:spcPct val="${val}"/></a:lnSpc></a:pPr>`))
      .join("");
  const canvas = await openSlide(
    p,
    textBox(40, 20, 200, 200, lines("200000")) + textBox(300, 20, 200, 200, lines("200%")),
  );
  await captureSlide(p, info, 2695);
  const number = await ink(canvas, [40, 20, 200, 200]);
  const percent = await ink(canvas, [300, 20, 200, 200]);
  expect(Math.abs(percent.bottom - number.bottom)).toBeLessThan(2);
});

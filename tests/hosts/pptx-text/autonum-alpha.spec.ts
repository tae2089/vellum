import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { marker, numbered } from "./autonum-fixture";
import { textBox } from "./fixture";

test("PPTX letter numbering continues with two letters after z #2811", async ({
  page: p,
}, info) => {
  const canvas = await openSlide(
    p,
    textBox(40, 40, 200, 240, numbered("alphaLcPeriod", 6, 24)) +
      textBox(280, 40, 200, 240, numbered("alphaUcParenR", 4, 25)) +
      textBox(520, 40, 160, 100, numbered("alphaLcPeriod", 1) + numbered("alphaUcParenR", 1)),
  );
  await captureSlide(p, info, 2811);
  const lower = await marker(canvas, 520, 40, 0);
  const upper = await marker(canvas, 520, 40, 1);
  // "a." and "A)" are the single-letter references for "aa." (27th) and "AA)".
  const aa = await marker(canvas, 40, 40, 3);
  const AA = await marker(canvas, 280, 40, 2);
  expect(lower.count).toBeGreaterThan(0);
  expect(aa.count).toBeGreaterThan(lower.count * 1.4);
  expect(AA.count).toBeGreaterThan(upper.count * 1.4);
});

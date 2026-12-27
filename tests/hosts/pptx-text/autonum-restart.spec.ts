import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { marker, numbered } from "./autonum-fixture";
import { textBox } from "./fixture";

test("PPTX numbering restarts where startAt changes #2812", async ({ page: p }, info) => {
  const canvas = await openSlide(
    p,
    textBox(40, 40, 200, 240, numbered("arabicPeriod", 2) + numbered("arabicPeriod", 2, 10)) +
      textBox(280, 40, 200, 100, numbered("arabicPeriod", 1, 3)),
  );
  await captureSlide(p, info, 2812);
  // "10." has one more glyph than the reference "3.".
  const single = await marker(canvas, 280, 40, 0);
  const second = await marker(canvas, 40, 40, 1);
  const restarted = await marker(canvas, 40, 40, 2);
  expect(single.count).toBeGreaterThan(0);
  expect(restarted.right - restarted.left).toBeGreaterThan((second.right - second.left) * 1.4);
});

import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";

test("PPTX justified emoji line stays inside its box #3454", async ({ page: p }, info) => {
  const family = "👨‍👩‍👧‍👦";
  const line = `가족 ${family}${family}${family} 사진과 국기 🇰🇷 를 함께 넣은 문장이 다음 줄까지 이어집니다`;
  const canvas = await openSlide(
    p,
    textBox(40, 40, 300, 200, para(run(line, 'sz="2400"'), '<a:pPr algn="just"/>')),
  );
  await captureSlide(p, info, 3454);
  // Nothing is painted to the right of the box.
  expect((await ink(canvas, [342, 40, 370, 200])).count).toBe(0);
  expect((await ink(canvas, [40, 40, 300, 200])).count).toBeGreaterThan(100);
});

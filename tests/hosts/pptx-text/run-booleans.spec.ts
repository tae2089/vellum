import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";

test('PPTX bold and italic written as "true" render like "1" #2698', async ({ page: p }, info) => {
  const rows = ["", 'b="1"', 'b="true"', 'i="1"', 'i="true"'];
  const canvas = await openSlide(
    p,
    rows
      .map((flag, i) =>
        textBox(40, 20 + i * 60, 400, 50, para(run("Heavy HHHH", `sz="3000" ${flag}`))),
      )
      .join(""),
  );
  await captureSlide(p, info, 2698);
  const marks = [];
  for (let i = 0; i < rows.length; i++) marks.push(await ink(canvas, [40, 20 + i * 60, 400, 50]));
  const [plain, bold, boldTrue, italic, italicTrue] = marks;
  expect(bold.count).toBeGreaterThan(plain.count * 1.15);
  expect(boldTrue.count).toBeGreaterThan(bold.count * 0.95);
  expect(italicTrue.count).toBeGreaterThan(italic.count * 0.95);
  expect(Math.abs(italicTrue.right - italic.right)).toBeLessThan(1);
});

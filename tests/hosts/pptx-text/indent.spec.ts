import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";

const TEXT = Array(8).fill("HHHH").join(" ");

test("PPTX first line indent moves only the first line #2607", async ({ page: p }, info) => {
  const indented = (pPr: string) => para(run(TEXT), pPr);
  const canvas = await openSlide(
    p,
    textBox(40, 40, 260, 150, indented('<a:pPr indent="457200"/>')) +
      textBox(360, 40, 260, 150, indented('<a:pPr marL="457200" indent="228600"/>')),
  );
  await captureSlide(p, info, 2607);
  // 20 pt text has 27 pt lines.
  const left = async (x: number, row: number) =>
    (await ink(canvas, [x, 40 + 3.6 + row * 27 + 1, 260, 24])).left - x - 7.2;
  expect((await left(40, 0)) - (await left(40, 1))).toBeCloseTo(36, -0.5);
  expect((await left(360, 0)) - (await left(360, 1))).toBeCloseTo(18, -0.5);
  expect(await left(360, 1)).toBeGreaterThan(34);
});

import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";

const TEXT = Array(8).fill("HHHH").join(" ");
const level = (marL: number, indent: number, bullet: string) =>
  para(run(TEXT), `<a:pPr marL="${marL}" indent="${indent}">${bullet}</a:pPr>`);

test("PPTX bullets and numbers sit at marL + indent #2608", async ({ page: p }, info) => {
  const canvas = await openSlide(
    p,
    textBox(40, 40, 260, 100, level(457200, -457200, '<a:buChar char="•"/>')) +
      textBox(360, 40, 260, 100, level(457200, -457200, '<a:buAutoNum type="arabicPeriod"/>')) +
      textBox(40, 200, 260, 100, level(742950, -285750, '<a:buChar char="•"/>')),
  );
  await captureSlide(p, info, 2608);
  const check = async (x: number, y: number, marker: number, text: number) => {
    // 20 pt text has 27 pt lines; the marker is left of the text position.
    const mark = await ink(canvas, [x, y + 3.6 + 1, 7.2 + text - 2, 24]);
    const second = await ink(canvas, [x, y + 3.6 + 28, 260, 24]);
    expect(mark.left - x - 7.2).toBeLessThan(marker + 4);
    expect(mark.left - x - 7.2).toBeGreaterThan(marker - 2);
    expect(second.left - x - 7.2).toBeCloseTo(text + 1.5, -0.5);
  };
  await check(40, 40, 0, 36);
  await check(360, 40, 0, 36);
  await check(40, 200, 36, 58.5);
});

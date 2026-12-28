import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";

test("PPTX list style spacing is applied to paragraphs #2774", async ({ page: p }, info) => {
  const lines = ["HHHH", "HHHH", "HHHH"].map((text) => para(run(text))).join("");
  const level = (spacing: string) => `<a:lvl1pPr>${spacing}</a:lvl1pPr>`;
  const canvas = await openSlide(
    p,
    textBox(40, 20, 150, 300, lines) +
      textBox(220, 20, 150, 300, lines, level('<a:lnSpc><a:spcPct val="200000"/></a:lnSpc>')) +
      textBox(400, 20, 150, 300, lines, level('<a:spcBef><a:spcPts val="1800"/></a:spcBef>')),
  );
  await captureSlide(p, info, 2774);
  const height = async (x: number) => {
    const all = await ink(canvas, [x, 20, 150, 300]);
    return all.bottom - all.top;
  };
  const [plain, spaced, before] = [await height(40), await height(220), await height(400)];
  // Two extra 27 pt line advances, and two extra 18 pt gaps between paragraphs.
  expect(spaced - plain).toBeCloseTo(54, -0.5);
  expect(before - plain).toBeCloseTo(36, -0.5);
});

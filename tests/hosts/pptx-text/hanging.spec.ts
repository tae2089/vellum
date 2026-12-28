import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";

const HANG = '<a:pPr marL="457200" indent="-457200"/>';

test("PPTX hanging indent without a bullet #2457", async ({ page: p }, info) => {
  const canvas = await openSlide(
    p,
    textBox(40, 40, 260, 150, para(run(Array(8).fill("HHHH").join(" ")), HANG)) +
      textBox(360, 40, 260, 150, para(run("H\tHHHH"), HANG)),
  );
  await captureSlide(p, info, 2457);
  const row = (i: number) => ink(canvas, [40, 40 + 3.6 + i * 27 + 1, 260, 24]);
  expect((await row(1)).left - (await row(0)).left).toBeCloseTo(36, -0.5);
  // The text after the tab starts at the hanging position, not at the next 72 pt stop.
  const after = await ink(canvas, [360 + 7.2 + 24, 44, 200, 24]);
  expect(after.left - 360 - 7.2).toBeCloseTo(37, -0.5);
});

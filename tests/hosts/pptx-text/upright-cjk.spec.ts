import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";

test("PPTX eaVert keeps East Asian characters upright #2821", async ({ page: p }, info) => {
  const box = (x: number, vert: string) =>
    textBox(x, 40, 100, 200, para(run("一", 'sz="4000"'))).replace(
      "<a:bodyPr/>",
      `<a:bodyPr vert="${vert}"/>`,
    );
  const canvas = await openSlide(p, box(100, "eaVert") + box(300, "vert"));
  await captureSlide(p, info, 2821);
  const upright = await ink(canvas, [100, 40, 100, 200]);
  const lying = await ink(canvas, [300, 40, 100, 200]);
  // The single horizontal stroke stays wide when upright and turns tall when lying.
  expect(upright.right - upright.left).toBeGreaterThan((upright.bottom - upright.top) * 3);
  expect(lying.bottom - lying.top).toBeGreaterThan((lying.right - lying.left) * 3);
});

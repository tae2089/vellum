import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { para, run, textBox } from "./fixture";

test("PPTX draws two lines for a double strikethrough #2609", async ({ page: p }, info) => {
  const box = (y: number, strike: string) =>
    textBox(40, y, 300, 60, para(run("      ", `sz="4000" strike="${strike}"`) + run(".")));
  const canvas = await openSlide(p, box(40, "sngStrike") + box(150, "dblStrike"));
  await captureSlide(p, info, 2609);
  // Count the separate dark stripes down a column through the struck spaces.
  const stripes = (y: number) =>
    canvas.evaluate((c: HTMLCanvasElement, top) => {
      const scale = c.width / 720;
      const data = c
        .getContext("2d")
        ?.getImageData(Math.round(60 * scale), Math.round(top * scale), 1, Math.round(60 * scale));
      let count = 0;
      let dark = false;
      for (let i = 0; i < (data?.data.length ?? 0); i += 4) {
        const now = (data?.data[i] ?? 255) < 160;
        if (now && !dark) count += 1;
        dark = now;
      }
      return count;
    }, y);
  expect(await stripes(40)).toBe(1);
  expect(await stripes(150)).toBe(2);
});

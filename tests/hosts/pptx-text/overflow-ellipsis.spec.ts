import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";

test("PPTX ellipsis overflow hides the lines below the box #3487", async ({ page: p }, info) => {
  const body = Array.from({ length: 5 }, () => para(run("HHHH"))).join("");
  const box = textBox(40, 40, 300, 70, body).replace(
    "<a:bodyPr/>",
    '<a:bodyPr vertOverflow="ellipsis"/>',
  );
  const canvas = await openSlide(p, box);
  await captureSlide(p, info, 3487);
  const all = await ink(canvas, [40, 40, 300, 200]);
  expect(all.bottom).toBeLessThan(112);
});

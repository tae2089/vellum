import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";

test("#3748 PPTX ellipsis overflow applies to columns", async ({ page: p }, info) => {
  const body = Array.from({ length: 9 }, () => para(run("HHHH"))).join("");
  const box = textBox(40, 40, 400, 70, body).replace(
    "<a:bodyPr/>",
    '<a:bodyPr numCol="2" vertOverflow="ellipsis"/>',
  );
  const canvas = await openSlide(p, box);
  await captureSlide(p, info, 3748);
  const all = await ink(canvas, [40, 40, 400, 250]);
  expect(all.bottom).toBeLessThan(112);
});

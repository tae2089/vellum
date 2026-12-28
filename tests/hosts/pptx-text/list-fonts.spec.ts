import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";

test("PPTX shape list style fonts are used #2751", async ({ page: p }, info) => {
  const text = para(run("iiiiiiiiiiiiiiiiiiii"));
  const mono = '<a:lvl1pPr><a:defRPr><a:latin typeface="Courier New"/></a:defRPr></a:lvl1pPr>';
  const canvas = await openSlide(
    p,
    textBox(40, 40, 400, 40, text) + textBox(40, 120, 400, 40, text, mono),
  );
  await captureSlide(p, info, 2751);
  const plain = await ink(canvas, [40, 40, 400, 40]);
  const styled = await ink(canvas, [40, 120, 400, 40]);
  // Monospaced "i" is far wider than the proportional one.
  expect(styled.right - styled.left).toBeGreaterThan((plain.right - plain.left) * 1.5);
});

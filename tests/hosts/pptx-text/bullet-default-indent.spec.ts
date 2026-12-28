import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";

test("PPTX bullet without indent starts at marL #3453", async ({ page: p }, info) => {
  const bulleted = para(run("HHHH"), '<a:pPr marL="914400"><a:buChar char="•"/></a:pPr>');
  const canvas = await openSlide(p, textBox(40, 40, 300, 60, bulleted));
  await captureSlide(p, info, 3453);
  const all = await ink(canvas, [40, 40, 300, 60]);
  // 72 pt margin past the 7.2 pt inset: nothing is painted left of it.
  expect(all.left - 40 - 7.2).toBeGreaterThan(68);
});

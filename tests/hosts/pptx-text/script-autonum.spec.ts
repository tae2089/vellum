import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { para, run, textBox } from "./fixture";

test("PPTX Arabic and Hindi letter numbers #3464", async ({ page: p }, info) => {
  const item = (type: string) => para(run("item"), `<a:pPr><a:buAutoNum type="${type}"/></a:pPr>`);
  await openSlide(p, textBox(40, 40, 300, 100, item("arabic1Minus") + item("hindiAlphaPeriod")));
  await captureSlide(p, info, 3464);
  await expect(p.getByTestId("document-warnings-banner")).toHaveCount(0);
});

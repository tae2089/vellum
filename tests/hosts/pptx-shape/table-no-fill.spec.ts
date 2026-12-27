import { expect, test } from "@playwright/test";
import { captureSlide, cell, fill, openSlide, row, table } from "../pptx-table-fixture";
import { pixels } from "./shape-fixture";

test("#2775 explicit cell noFill shows the slide beneath a styled table", async ({
  page,
}, info) => {
  const props =
    '<a:tblPr firstRow="1" bandRow="1"><a:tableStyleId>{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}</a:tableStyleId></a:tblPr>';
  const cells = ["", "<a:noFill/>", "<a:lnL><a:noFill/></a:lnL>"].map((v) => cell("", v)).join("");
  const background = `<p:bg><p:bgPr>${fill("FFE39D")}</p:bgPr></p:bg>`;
  const canvas = await openSlide(page, table(row(cells), [80, 80, 80], 40, props), {}, background);
  expect(
    await canvas.evaluate(pixels, [
      [80, 60],
      [160, 60],
      [240, 60],
    ]),
  ).toEqual([
    [37, 99, 235, 255],
    [255, 227, 157, 255],
    [37, 99, 235, 255],
  ]);
  await captureSlide(page, info, 2775);
});

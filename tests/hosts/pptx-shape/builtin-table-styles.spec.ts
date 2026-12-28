import { expect, test } from "@playwright/test";
import { captureSlide, cell, fill, openSlide, row, table } from "../pptx-table-fixture";
import { pixels } from "./shape-fixture";

test("#2797 no-grid and grid styles preserve slide background and other presets differ", async ({
  page,
}, info) => {
  const ids = [
    "2D5ABB26-0587-4C30-8999-92F81FD0307C",
    "5940675A-B579-460E-94D1-54222C63F5DA",
    "9D7B26C5-4107-4FEC-AEDC-1716B250A1EF",
    "E8034E78-7F5D-4C2E-B375-FC64B27BC917",
    "3C2FFA5D-87B4-456A-9821-1D502468CF0F",
  ];
  const content = ids
    .map((id, i) =>
      table(
        row(cell("")).repeat(3),
        [90],
        120,
        `<a:tblPr firstRow="1" bandRow="1"><a:tableStyleId>{${id}}</a:tableStyleId></a:tblPr>`,
      ).replace('x="508000"', `x="${(40 + 120 * i) * 12700}"`),
    )
    .join("");
  const canvas = await openSlide(
    page,
    content,
    {},
    `<p:bg><p:bgPr>${fill("FFE39D")}</p:bgPr></p:bg>`,
  );
  const colors = await canvas.evaluate(pixels, [
    [80, 60],
    [200, 60],
    [320, 60],
    [440, 60],
    [560, 60],
    [160, 60],
    [40, 60],
  ]);
  const background = [255, 227, 157, 255];
  expect(colors.slice(0, 5)).toEqual([
    background,
    background,
    background,
    [0, 0, 0, 255],
    [37, 99, 235, 255],
  ]);
  expect(colors[5]?.[0]).toBeLessThan(210);
  expect(colors[6]).toEqual(background);
  await captureSlide(page, info, 2797);
});

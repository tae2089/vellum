import { expect, test } from "vitest";
import { parseXlsxArchive } from "../../src/adapters/xlsx/xlsx-parser.js";
import { parseShapeStyle, positionShapeRuns } from "../../src/adapters/xlsx/xlsx-shape.js";
import { inheritedFallbackText, listText, shapeBulletsWorkbook } from "./shape-bullets-fixture.js";

test("worksheet shape numbering continues from saved start and linked image reserves its own space #3403", async () => {
  const { sheets } = await parseXlsxArchive(shapeBulletsWorkbook(), "list.xlsx");
  const shape = sheets[0]?.shapes?.[0];
  if (!shape) throw new Error("missing drawing");
  expect(shape.text.split("\n")).toEqual([
    `4. ${listText[0]}`,
    `5. ${listText[1]}`,
    listText[2],
    `▪ ${listText[3]}`,
    listText[4],
  ]);
  const placed = positionShapeRuns(
    shape,
    { x: 0, y: 0, width: 300, height: 200 },
    (s) => s.length * 12,
  );
  const img = placed.find((run) => run.pictureBullet);
  const description = placed.find((run) => run.text === listText[2]);
  expect(img?.pictureBullet?.path).toBe("xl/media/tile.png");
  expect(img?.width).toBeGreaterThan(12);
  expect(img?.y).toBe(description?.y);
  expect(img?.x ?? 900).toBeLessThan(description?.x ?? 0);
  expect(description?.offset).toBe(shape.text.indexOf(listText[2]));
});

test("XLSX list defaults and levels reach the shape, with direct markers overriding them #3758", async () => {
  const { sheets } = await parseXlsxArchive(shapeBulletsWorkbook(false, true), "inherited.xlsx");
  const shape = sheets[0]?.shapes?.[0];
  expect(shape?.text.split("\n")).toEqual([
    `4. ${listText[0]}`,
    `5. ${listText[1]}`,
    listText[2],
    `▪ ${listText[3]}`,
    listText[4],
    `• ${inheritedFallbackText}`,
  ]);
  expect(shape?.textBox?.paragraphs[2]?.pictureBullet).toEqual({
    path: "xl/media/tile.png",
    scale: 1.5,
  });
  expect(shape?.textBox?.paragraphs[4]?.pictureBullet).toBeUndefined();
});

test("explicit numbering start restarts the current level without restarting its next inherited paragraph #3758", () => {
  const p = (value: string, props = "") => `<a:p>${props}<a:r><a:t>${value}</a:t></a:r></a:p>`;
  const explicit = '<a:pPr><a:buAutoNum type="alphaLcParenR" startAt="7"/></a:pPr>';
  const text = `<xdr:txBody><a:lstStyle><a:lvl1pPr><a:buAutoNum type="alphaLcParenR" startAt="4"/></a:lvl1pPr></a:lstStyle>${p("처음")}${p("재시작", explicit)}${p("다음")}</xdr:txBody>`;
  expect(parseShapeStyle(text).text).toBe("d) 처음\ng) 재시작\nh) 다음");
});

test("missing shape bullet images still reserve a marker and keep the next ordinary paragraph #3403", async () => {
  const { sheets } = await parseXlsxArchive(shapeBulletsWorkbook(true), "list.xlsx");
  const shape = sheets[0]?.shapes?.[0];
  expect(shape?.textBox?.paragraphs[2]?.pictureBullet).toBeDefined();
  expect(shape?.textBox?.paragraphs[2]?.pictureBullet?.path).toBeUndefined();
  expect(shape?.textBox?.paragraphs[4]?.runs[0]?.text).toBe(listText[4]);
});

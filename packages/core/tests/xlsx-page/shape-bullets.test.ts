import { expect, test } from "vitest";
import { parseXlsxArchive } from "../../src/adapters/xlsx/xlsx-parser.js";
import { positionShapeRuns } from "../../src/adapters/xlsx/xlsx-shape.js";
import { listText, shapeBulletsWorkbook } from "./shape-bullets-fixture.js";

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

test("missing shape bullet images still reserve a marker and keep the next ordinary paragraph #3403", async () => {
  const { sheets } = await parseXlsxArchive(shapeBulletsWorkbook(true), "list.xlsx");
  const shape = sheets[0]?.shapes?.[0];
  expect(shape?.textBox?.paragraphs[2]?.pictureBullet).toBeDefined();
  expect(shape?.textBox?.paragraphs[2]?.pictureBullet?.path).toBeUndefined();
  expect(shape?.textBox?.paragraphs[4]?.runs[0]?.text).toBe(listText[4]);
});

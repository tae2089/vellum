import { expect, test } from "vitest";
import { drawXlsxHeaderFooter } from "../../src/adapters/xlsx/xlsx-page/header-footer-draw.js";
import { parseXlsxArchive } from "../../src/adapters/xlsx/xlsx-parser.js";
import { documentWarnings } from "../../src/document-warnings.js";
import { headerPictureWorkbook } from "./header-picture-fixture.js";

test("saved XLSX VML logo paints on the left header and right footer using its physical size #3552", async () => {
  const { sheets, warnings } = await parseXlsxArchive(headerPictureWorkbook(), "activity.xlsx");
  const saved = sheets[0]?.printSettings?.headerFooter;
  if (!saved) throw new Error("missing print settings");
  expect(warnings ?? []).not.toContain(documentWarnings.xlsxHeaderFooter);
  const draw: Array<[number, number, number, number]> = [];
  const words: string[] = [];
  const ctx = {
    save() {},
    restore() {},
    measureText: (text: string) => ({ width: text.length * 10 }),
    fillText: (text: string) => words.push(text),
    drawImage: (_image: ImageBitmap, x: number, y: number, w: number, h: number) =>
      draw.push([x, y, w, h]),
  } as unknown as CanvasRenderingContext2D;
  const logo = { width: 8, height: 8 } as ImageBitmap;
  drawXlsxHeaderFooter(
    ctx,
    saved,
    { page: 1, total: 1, first: true, sheetName: "인쇄 보고서", fileName: "activity.xlsx" },
    { width: 816, height: 1056, left: 67.2, right: 748.8, scale: 1 },
    "sans-serif",
    new Map([["xl/media/logo.png", logo]]),
  );
  expect(draw.map((coords) => coords.map(Math.round))).toEqual([
    [67, 29, 112, 28],
    [637, 999, 112, 28],
  ]);
  expect(words).toContain("활동 보고서");
  expect(words.join("")).toContain("1 / 1");
});

test("VML header picture crop, gray and bilevel effects belong to the chosen slot #3759", async () => {
  for (const effect of ["gray", "mono"] as const) {
    const { sheets } = await parseXlsxArchive(
      headerPictureWorkbook(false, effect),
      "picture-effects.xlsx",
    );
    const pictures = sheets[0]?.printSettings?.headerFooter?.pictures;
    expect(pictures?.get("LH")?.style).toMatchObject({
      crop: { l: 0.25, t: 0, r: 0.5, b: 0 },
      ...(effect === "gray" ? { gray: true } : { bilevel: true }),
    });
    expect(pictures?.get("RF")?.style).toBeUndefined();
  }
});

test("a missing local print logo retains the missing-picture warning #3552", async () => {
  const result = await parseXlsxArchive(headerPictureWorkbook(true), "missing.xlsx");
  expect(result.warnings).toContain(documentWarnings.xlsxHeaderFooter);
});

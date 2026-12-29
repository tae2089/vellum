import { chartPicturePaths } from "../office-chart/extras/index.js";
import type { XlsxSheet } from "./xlsx-types.js";

function addShapeBulletPaths(sheet: XlsxSheet, paths: Set<string>): void {
  for (const shape of sheet.shapes ?? []) {
    for (const para of shape.textBox?.paragraphs ?? []) {
      const path = para.pictureBullet?.path;
      if (path) paths.add(path);
    }
  }
}

function addHeaderFooterPaths(sheet: XlsxSheet, paths: Set<string>): void {
  const hf = sheet.printSettings?.headerFooter;
  if (!hf?.pictures) return;
  for (const pic of hf.pictures.values()) {
    if (pic.path) paths.add(pic.path);
  }
}

function addChartPaths(sheet: XlsxSheet, paths: Set<string>): void {
  for (const item of sheet.charts ?? []) {
    if (!item.chart) continue;
    for (const path of chartPicturePaths(item.chart)) paths.add(path);
  }
}

/** Collects every media archive path referenced by a single worksheet for lazy slice loading. */
export function collectXlsxSheetMediaPaths(sheet: XlsxSheet): string[] {
  const paths = new Set<string>();
  for (const img of sheet.images ?? []) {
    if (img.mediaPath) paths.add(img.mediaPath);
  }
  if (sheet.backgroundPicture) paths.add(sheet.backgroundPicture);
  addShapeBulletPaths(sheet, paths);
  addHeaderFooterPaths(sheet, paths);
  addChartPaths(sheet, paths);
  return [...paths];
}

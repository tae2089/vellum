import { chartPicturePaths } from "../../office-chart/extras/index.js";
import { decodeOfficeImagesBatch } from "../../office-image-bitmap.js";
import { resolveAnchorBounds } from "../xlsx-overlays.js";
import type { XlsxGridLayout } from "../xlsx-renderer.js";
import type { XlsxSheet } from "../xlsx-types.js";

/** Chart drawings refer to the same internal media pool and bitmap budget as worksheet images. */
export async function prepareXlsxChartPictures(
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  media: ReadonlyMap<string, Uint8Array> | undefined,
  cache: Map<string, ImageBitmap | null>,
  onWarning?: (warning: string) => void,
) {
  const charts = sheet.charts;
  if (!charts?.length) return undefined;
  const paths = new Set<string>();
  for (const item of sheet.chartSheet ? charts.slice(0, 1) : charts) {
    if (!item.chart || (!sheet.chartSheet && !resolveAnchorBounds(item, layout, 120, 80))) continue;
    for (const path of chartPicturePaths(item.chart)) paths.add(path);
  }
  if (!paths.size) return undefined;
  const result = await decodeOfficeImagesBatch([...paths], (path) => media?.get(path), cache);
  for (const warning of result.warnings) onWarning?.(warning);
  return result.bitmaps;
}

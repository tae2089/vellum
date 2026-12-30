import { formatChartWarnings } from "../adapters/office-chart/chart-warnings.js";
import { attachChartUserShapes } from "../adapters/office-chart/extras/index.js";
import { resolveChartTheme } from "../adapters/office-chart/theme-fill.js";
import { parseOoxmlChartXml } from "../adapters/office-charts-omml.js";
import { normalizeOfficeXml } from "../adapters/office-zip.js";
import { readDrawingShape } from "../adapters/xlsx/xlsx-drawings.js";
import { resolveSavedColors } from "../adapters/xlsx/xlsx-page/saved-smart-art.js";
import { stepShape } from "../adapters/xlsx/xlsx-page/smart-art-process.js";
import type { XlsxSheet, XlsxSheetChart, XlsxSheetShape } from "../adapters/xlsx/xlsx-types.js";

/**
 * The Rust parser finds a sheet's charts and shapes, checks their limits and places them. Their
 * DrawingML arrives as XML and is read here, by the functions DOCX and PPTX use, so that all
 * three formats support the same charts, colours and gradients.
 */
type RawChart = XlsxSheetChart & {
  chartPath?: string;
  chartXml?: string;
  drawingXml?: string;
  drawingPictures?: Record<string, string>;
};

type RawShape = XlsxSheetShape & {
  shapeXml?: string;
  shapePictures?: Record<string, string>;
  smartArt?: "saved" | "step";
};

type Theme = ReadonlyMap<string, string>;

function readChart(raw: RawChart, theme: Theme, warnings: string[]): XlsxSheetChart {
  const { chartPath, chartXml, drawingXml, drawingPictures, ...anchor } = raw;
  if (chartXml === undefined) return raw;
  const parsed = parseOoxmlChartXml(normalizeOfficeXml(chartXml));
  const chartWarnings = formatChartWarnings(parsed, chartPath);
  warnings.push(...chartWarnings);
  if (!parsed.series.some((s) => s.values.length > 0)) {
    if (parsed.type !== "unsupported" || chartWarnings.length === 0) {
      warnings.push(`Unsupported or empty chart: ${chartPath}`);
    }
    return { ...anchor, chart: null, fallbackLabel: parsed.title || "Chart unavailable" };
  }
  const pictures = drawingPictures && new Map(Object.entries(drawingPictures));
  const chart =
    drawingXml === undefined
      ? parsed
      : attachChartUserShapes(parsed, normalizeOfficeXml(drawingXml), pictures);
  return { ...anchor, chart: resolveChartTheme(chart, theme) };
}

function readShape(raw: RawShape, theme: Theme): XlsxSheetShape | undefined {
  const { shapeXml, shapePictures, smartArt, ...placed } = raw;
  if (shapeXml === undefined) return raw;
  const source = normalizeOfficeXml(shapeXml);
  if (smartArt === "step") return { ...stepShape(source, theme), ...placed };
  const xml = smartArt === "saved" ? resolveSavedColors(source, new Map(theme)) : source;
  const shape = readDrawingShape(xml, (id) => shapePictures?.[id], theme);
  return shape && { ...shape, ...placed };
}

/** Reads the charts and shapes of one sheet in place. */
export function hydrateSheetDrawings(sheet: XlsxSheet, theme: Theme, warnings: string[]): void {
  if (sheet.charts) sheet.charts = sheet.charts.map((chart) => readChart(chart, theme, warnings));
  if (!sheet.shapes) return;
  const shapes = sheet.shapes.flatMap((shape) => readShape(shape, theme) ?? []);
  for (const shape of shapes) {
    sheet.rows = Math.max(sheet.rows, shape.toRow + 1);
    sheet.cols = Math.max(sheet.cols, shape.toCol + 1);
  }
  if (shapes.length) sheet.shapes = shapes;
  else delete sheet.shapes;
}

import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import type { PlotRect } from "../../office-chart-axes.js";
import { formatChartNumber, truncateWithEllipsis } from "../../office-chart-format.js";
import type { ChartBounds } from "../../office-chart-geometry.js";
import { resolveSeriesColor } from "../../office-chart-legend.js";
import { matchBalancedTags } from "../../office-xml-balance.js";
import type { OoxmlChart } from "../chart-types.js";
import { type ExtraColor, readExtraColor } from "./theme-color.js";

export interface ChartDataTable {
  horizontal: boolean;
  vertical: boolean;
  outline: boolean;
  keys: boolean;
  /** The table's own text: points, color and weight. */
  size?: number;
  text?: ExtraColor;
  bold?: boolean;
}

const ROW = 12;
const FONT = 8;
/** The category labels of the axis stay between the plot and the table. */
const AXIS_LABELS = 20;

/** The default run properties of `c:dTable/c:txPr`. */
function tableFont(body: string): Pick<ChartDataTable, "size" | "text" | "bold"> {
  const txPr = matchBalancedTags(body, ["c:txPr"])[0]?.body ?? "";
  const run = matchBalancedTags(txPr, ["a:defRPr"])[0];
  const size = Number(getXmlAttr(run?.attrs ?? "", "sz")) / 100;
  const text = readExtraColor(run?.body);
  return {
    ...(size > 0 ? { size: Math.min(size, 40) } : {}),
    ...(text.color || text.themeXml ? { text } : {}),
    ...(["1", "true"].includes(getXmlAttr(run?.attrs ?? "", "b") ?? "") ? { bold: true } : {}),
  };
}

export function parseDataTable(plotArea: string): ChartDataTable | undefined {
  const body = matchBalancedTags(plotArea, ["c:dTable"])[0]?.body;
  if (body === undefined) return undefined;
  const on = (tag: string) => {
    const header = matchTagBlocks(body, tag)[0]?.header;
    return Boolean(header) && !["0", "false"].includes(getXmlAttr(header ?? "", "val") ?? "1");
  };
  return {
    ...tableFont(body),
    horizontal: on("c:showHorzBorder"),
    vertical: on("c:showVertBorder"),
    outline: on("c:showOutline"),
    keys: on("c:showKeys"),
  };
}

const rowHeight = (table: ChartDataTable | undefined) =>
  table?.size ? Math.max(ROW, table.size * 1.5) : ROW;

/** Whether the category names of the axis stand over the table's columns, naming them (#3733). */
function axisNamesColumns(chart: OoxmlChart, shift: number, column: number): boolean {
  const upright = ["bar", "line", "area"].includes(chart.type) && chart.barDir !== "bar";
  const shown = !chart.catAxis?.deleted && chart.catAxis?.tickLblPos !== "none";
  return upright && shown && shift < column / 4;
}

/** A header row of categories and one row per series, at most two fifths of the chart. */
export function dataTableSpace(chart: OoxmlChart, bounds: ChartBounds): number {
  const rows = chart.series.length + 1;
  const table = (chart as { extras?: { dataTable?: ChartDataTable } }).extras?.dataTable;
  return Math.min(rows * rowHeight(table) + 4, Math.floor(bounds.height * 0.4));
}

interface Grid {
  left: number;
  first: number;
  right: number;
  top: number;
  row: number;
  rows: number;
  columns: number;
}

function strokeGrid(ctx: CanvasRenderingContext2D, table: ChartDataTable, grid: Grid) {
  const { left, first, right, top, row, rows, columns } = grid;
  const bottom = top + rows * row;
  const line = (x1: number, y1: number, x2: number, y2: number) => {
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
  };
  ctx.strokeStyle = "#94a3b8";
  ctx.lineWidth = 0.75;
  ctx.beginPath();
  if (table.horizontal) {
    for (let i = 1; i < rows; i++) line(left, top + i * row, right, top + i * row);
  }
  if (table.vertical) {
    const width = (right - first) / columns;
    for (let i = 0; i < columns; i++) line(first + i * width, top, first + i * width, bottom);
  }
  if (table.outline) {
    line(left, top, right, top);
    line(right, top, right, bottom);
    line(right, bottom, left, bottom);
    line(left, bottom, left, top);
  }
  ctx.stroke();
}

function categoriesOf(chart: OoxmlChart): string[] {
  const named = chart.series.find((series) => series.categories.some(Boolean));
  const count = Math.max(0, ...chart.series.map((series) => series.values.length));
  return Array.from({ length: count }, (_, i) => named?.categories[i] ?? String(i + 1));
}

/** Draws the saved data table under the plot, its columns in line with the plot where they fit (#3391). */
export function drawDataTable(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  table: ChartDataTable,
  plot: PlotRect,
  bounds: ChartBounds,
): void {
  const categories = categoriesOf(chart);
  if (!categories.length) return;
  ctx.save();
  const size = table.size ?? FONT;
  ctx.font = `${table.bold ? "700 " : ""}${size}px system-ui, sans-serif`;
  ctx.textBaseline = "middle";
  const names = chart.series.map((series) => series.name);
  const keyWidth = table.keys ? 10 : 0;
  const widest = Math.max(...names.map((name) => ctx.measureText(name).width));
  const nameWidth = Math.min(widest + keyWidth + 8, bounds.width * 0.3);
  const space = dataTableSpace(chart, bounds);
  const row = Math.min(rowHeight(table), (space - 4) / (chart.series.length + 1));
  const titled = chart.catAxis?.title ? 14 : 0;
  const left = bounds.x + 4;
  const first = Math.max(plot.x, left + nameWidth);
  const column = (plot.x + plot.w - first) / categories.length;
  // The axis names the columns already, so a header row would repeat them.
  const header = !axisNamesColumns(chart, first - plot.x, column);
  const rows = chart.series.length + (header ? 1 : 0);
  const grid = {
    left,
    first,
    right: plot.x + plot.w,
    top: plot.y + plot.h + AXIS_LABELS + titled,
    row,
    rows,
    columns: categories.length,
  };
  const width = (grid.right - first) / categories.length;
  const color = table.text?.color ?? chart.textAppearance?.color ?? "#1f2937";
  const write = (text: string, x: number, y: number, room: number, align: CanvasTextAlign) => {
    ctx.textAlign = align;
    ctx.fillText(truncateWithEllipsis(text, room, size, ctx), x, y);
  };
  const format = chart.valAxis?.numFmt;
  const values = chart.series.map((series) => series.values);
  const rowTexts = header ? [categories, ...values] : values;
  rowTexts.forEach((cells, r) => {
    const series = chart.series[r - (header ? 1 : 0)];
    const y = grid.top + (r + 0.5) * row;
    ctx.fillStyle = color;
    cells.forEach((cell, c) => {
      const text =
        typeof cell === "string"
          ? cell
          : Number.isFinite(cell)
            ? formatChartNumber(cell, series?.valueFormatCode ?? format, {
                date1904: chart.date1904,
              })
            : "";
      write(text, first + (c + 0.5) * width, y, width - 4, "center");
    });
    if (!series) return;
    write(series.name, left + keyWidth + 2, y, first - left - keyWidth - 4, "left");
    if (!table.keys) return;
    ctx.fillStyle = resolveSeriesColor(series, chart.series.indexOf(series));
    ctx.fillRect(left + 2, y - 3, 6, 6);
  });
  strokeGrid(ctx, table, grid);
  ctx.restore();
}

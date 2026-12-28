import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import type { XlsxRangeRef } from "../xlsx-range-ref.js";
import type {
  XlsxCellBorders,
  XlsxTableElementFormat,
  XlsxTableStyle,
  XlsxTableStyleElements,
} from "../xlsx-types.js";

type Range = Pick<XlsxRangeRef, "startRow" | "endRow" | "startCol" | "endCol">;
type Axis = "Row" | "Column";
type BandRole = keyof XlsxTableStyleElements;
interface Layer {
  role: BandRole;
  range: Range;
  transpose?: true;
}
interface Item {
  subtotal?: "first" | "second" | "third";
  grand?: true;
}
interface Axes {
  area: Range;
  data: Range;
  headerStart: number;
  rows: Item[];
  columns: Item[];
  bits: {
    rowStripe: boolean;
    colStripe: boolean;
    headers: boolean;
    totalRow: boolean;
    totalCol: boolean;
  };
}
const totals = /^(?:default|sum|countA|avg|max|min|product|count|stdDev|stdDevP|var|varP)$/;
const subtotalTiers = ["first", "second", "third"] as const;

export function pivotFlag(header: string, attr: string, fallback = true): boolean {
  const value = getXmlAttr(header, attr);
  return value === null ? fallback : value !== "0" && value !== "false";
}

export function pivotOffset(header: string, attr: string, fallback: number): number {
  const raw = getXmlAttr(header, attr);
  if (raw === null || !/^\d+$/.test(raw)) return fallback;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : fallback;
}

function readItems(xml: string, root: "rowItems" | "colItems"): Item[] {
  const items = matchTagBlocks(xml, root)[0];
  if (!items) return [];
  return matchTagBlocks(items.body, "i").map(({ header }) => {
    const kind = getXmlAttr(header, "t") ?? "data";
    if (kind === "grand") return { grand: true };
    const subtotal = totals.test(kind)
      ? subtotalTiers[Math.min(2, pivotOffset(header, "r", 0))]
      : undefined;
    return subtotal ? { subtotal } : {};
  });
}

export function readPivotAxes(
  pivot: { header: string; body: string },
  info: string,
  location: string,
  area: Range,
): Axes {
  const rows = readItems(pivot.body, "rowItems");
  const columns = readItems(pivot.body, "colItems");
  const startRow = Math.min(
    area.endRow + 1,
    area.startRow + pivotOffset(location, "firstDataRow", 1),
  );
  const startCol = Math.min(
    area.endCol + 1,
    area.startCol + pivotOffset(location, "firstDataCol", 1),
  );
  const totalRow =
    startRow <= area.endRow &&
    pivotFlag(pivot.header, "colGrandTotals") &&
    (rows.length === 0 || rows[area.endRow - startRow]?.grand === true);
  const totalCol =
    startCol <= area.endCol &&
    pivotFlag(pivot.header, "rowGrandTotals") &&
    columns[area.endCol - startCol]?.grand === true;
  return {
    area,
    rows,
    columns,
    data: {
      startRow,
      startCol,
      endRow: area.endRow - (totalRow ? 1 : 0),
      endCol: area.endCol - (totalCol ? 1 : 0),
    },
    headerStart: area.startRow + pivotOffset(location, "firstHeaderRow", 0),
    bits: {
      totalRow,
      totalCol,
      headers: pivotFlag(info, "showColHeaders"),
      rowStripe: pivotFlag(info, "showRowStripes", false),
      colStripe: pivotFlag(info, "showColStripes", false),
    },
  };
}

function bandRange(area: Range, axis: Axis, start: number, end = start): Range {
  return axis === "Row"
    ? { ...area, startRow: start, endRow: end }
    : { ...area, startCol: start, endCol: end };
}

function stripeLayer(style: XlsxTableStyle, area: Range, axis: Axis, index: number): Layer {
  const from = axis === "Row" ? area.startRow : area.startCol;
  const last = axis === "Row" ? area.endRow : area.endCol;
  const first = style.stripeSizes?.[`first${axis}Stripe`] ?? 1;
  const second = style.stripeSizes?.[`second${axis}Stripe`] ?? 1;
  const step = index - from;
  const at = step % (first + second);
  const cycle = index - at;
  const even = at < first;
  const start = even ? cycle : cycle + first;
  return {
    role: `${even ? "first" : "second"}${axis}Stripe`,
    range: bandRange(area, axis, start, Math.min(last, start + (even ? first : second) - 1)),
  };
}

function stripeLayers(styles: XlsxTableStyle, axes: Axes, row: number, col: number): Layer[] {
  const { area, bits, data } = axes;
  if (row < data.startRow || row > data.endRow || col > data.endCol) return [];
  const layers: Layer[] = [];
  if (bits.colStripe && col >= data.startCol) layers.push(stripeLayer(styles, data, "Column", col));
  if (bits.rowStripe)
    layers.push(stripeLayer(styles, { ...data, startCol: area.startCol }, "Row", row));
  return layers;
}

function itemLayers(axes: Axes, styles: XlsxTableStyle, row: number, col: number): Layer[] {
  const { area, bits, data, rows, columns } = axes;
  const rowItem = rows[row - data.startRow];
  const colItem = columns[col - data.startCol];
  const layers: Layer[] = [];
  if (colItem?.subtotal && row >= data.startRow)
    layers.push({
      role: `${colItem.subtotal}SubtotalColumn`,
      range: bandRange(area, "Column", col),
    });
  if (rowItem?.subtotal)
    layers.push({ role: `${rowItem.subtotal}SubtotalRow`, range: bandRange(area, "Row", row) });
  if (bits.headers && row >= axes.headerStart && row < data.startRow)
    layers.push({ role: "headerRow", range: bandRange(area, "Row", row) });
  if (bits.totalCol && col === area.endCol && row >= data.startRow) {
    const range = bandRange(area, "Column", col);
    layers.push(
      styles.elements.lastColumn
        ? { role: "lastColumn", range }
        : { role: "totalRow", range, transpose: true },
    );
  }
  if (bits.totalRow && row === area.endRow)
    layers.push({ role: "totalRow", range: bandRange(area, "Row", row) });
  return layers;
}

function transpose(border: XlsxCellBorders): XlsxCellBorders {
  return {
    left: border.top,
    right: border.bottom,
    top: border.left,
    bottom: border.right,
    horizontal: border.vertical,
    vertical: border.horizontal,
  };
}

function applyEdges(
  out: XlsxCellBorders,
  box: Range,
  row: number,
  col: number,
  border: XlsxCellBorders,
): void {
  const top = row === box.startRow ? border.top : undefined;
  const bottom = row === box.endRow ? border.bottom : border.horizontal;
  const left = col === box.startCol ? border.left : undefined;
  const right = col === box.endCol ? border.right : border.vertical;
  if (top) out.top = top;
  if (bottom) out.bottom = bottom;
  if (left) out.left = left;
  if (right) out.right = right;
}

/** Resolve overlapping differential formats before painting the cached cell; explicit XLSX styles win later. */
export function pivotCellFormat(
  styles: XlsxTableStyle,
  axes: Axes,
  row: number,
  col: number,
): XlsxTableElementFormat | undefined {
  const layers: Layer[] = [
    { role: "wholeTable", range: axes.area },
    ...stripeLayers(styles, axes, row, col),
    ...itemLayers(axes, styles, row, col),
  ];
  let resolved: XlsxTableElementFormat | undefined;
  const edges: XlsxCellBorders = {};
  for (const layer of layers) {
    const format = styles.elements[layer.role];
    if (!format) continue;
    const { borders, ...properties } = format;
    resolved = { ...resolved, ...properties, borders: edges };
    if (borders)
      applyEdges(edges, layer.range, row, col, layer.transpose ? transpose(borders) : borders);
  }
  return resolved;
}

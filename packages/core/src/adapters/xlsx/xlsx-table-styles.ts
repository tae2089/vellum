import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import type {
  XlsxBorderSide,
  XlsxDxfStyle,
  XlsxTableElementFormat,
  XlsxTableStyle,
  XlsxTableStyleCatalog,
  XlsxTableStyleElements,
} from "./xlsx-types.js";

/** The elements an ordinary table paints; pivot subtotals are drawn by pivot tables alone. */
type ElementType = Exclude<keyof XlsxTableStyleElements, `${string}Subtotal${string}`>;
type EdgeName = "top" | "right" | "bottom" | "left";

/** Elements from weakest to strongest; later ones override earlier ones (ECMA-376 18.18.93). */
const ELEMENT_ORDER: readonly ElementType[] = [
  "wholeTable",
  "firstColumnStripe",
  "secondColumnStripe",
  "firstRowStripe",
  "secondRowStripe",
  "lastColumn",
  "firstColumn",
  "headerRow",
  "totalRow",
  "firstHeaderCell",
  "lastHeaderCell",
  "firstTotalCell",
  "lastTotalCell",
];
/** Pivot subtotal elements are kept for pivot tables; ordinary tables never paint them (#2495). */
const PIVOT_ELEMENTS = ["first", "second", "third"].flatMap((level) => [
  `${level}SubtotalRow`,
  `${level}SubtotalColumn`,
]);
const KNOWN_ELEMENTS = new Set<string>([...ELEMENT_ORDER, ...PIVOT_ELEMENTS]);

/** Reads the workbook's own `<tableStyles>`, resolving each element to its dxf formatting. */
export function parseTableStyleCatalog(
  stylesXml: string,
  dxfs: readonly XlsxDxfStyle[],
  normalColor: string | undefined,
): XlsxTableStyleCatalog {
  const custom = new Map<string, XlsxTableStyle>();
  const root = matchTagBlocks(stylesXml, "tableStyles")[0];
  for (const style of root ? matchTagBlocks(root.body, "tableStyle") : []) {
    const name = getXmlAttr(style.header, "name");
    if (name) custom.set(decodeXmlEntities(name).toLowerCase(), parseTableStyle(style.body, dxfs));
  }
  const defaultName = root ? getXmlAttr(root.header, "defaultTableStyle") : null;
  const defaultPivotName = root ? getXmlAttr(root.header, "defaultPivotStyle") : null;
  return {
    custom,
    ...(defaultPivotName ? { defaultPivotName: decodeXmlEntities(defaultPivotName) } : {}),
    ...(defaultName ? { defaultName: decodeXmlEntities(defaultName) } : {}),
    ...(normalColor ? { normalColor } : {}),
  };
}

function parseTableStyle(body: string, dxfs: readonly XlsxDxfStyle[]): XlsxTableStyle {
  const elements: XlsxTableStyleElements = {};
  const stripeSizes: XlsxTableStyle["stripeSizes"] = {};
  for (const block of matchTagBlocks(body, "tableStyleElement")) {
    const type = getXmlAttr(block.header, "type") ?? "";
    if (!KNOWN_ELEMENTS.has(type)) continue;
    const key = type as keyof XlsxTableStyleElements;
    const size = Number.parseInt(getXmlAttr(block.header, "size") ?? "1", 10);
    if (size > 1) stripeSizes[key] = size;
    const dxf = dxfs[Number.parseInt(getXmlAttr(block.header, "dxfId") ?? "", 10)];
    if (dxf) elements[key] = dxf;
  }
  return { elements, stripeSizes };
}

export interface TableRegion {
  r0: number;
  r1: number;
  c0: number;
  c1: number;
  /** First and last row between the header and totals rows. */
  dataStart: number;
  dataEnd: number;
}

export interface TableOptions {
  rowStripes: boolean;
  columnStripes: boolean;
  firstColumn: boolean;
  lastColumn: boolean;
}

interface Area {
  r0: number;
  r1: number;
  c0: number;
  c1: number;
}

/** Locates the stripe band covering `offset`, or `undefined` when it belongs to the other stripe. */
function stripeSpan(
  style: XlsxTableStyle,
  axis: "Row" | "Column",
  which: "first" | "second",
  offset: number,
): [start: number, end: number] | undefined {
  const first = style.stripeSizes?.[`first${axis}Stripe`] ?? 1;
  const second = style.stripeSizes?.[`second${axis}Stripe`] ?? 1;
  const cycle = Math.floor(offset / (first + second)) * (first + second);
  const start = which === "first" ? cycle : cycle + first;
  const end = start + (which === "first" ? first : second) - 1;
  return offset >= start && offset <= end ? [start, end] : undefined;
}

function rowStripeArea(
  style: XlsxTableStyle,
  which: "first" | "second",
  region: TableRegion,
  options: TableOptions,
  row: number,
): Area | undefined {
  if (!options.rowStripes) return undefined;
  const base = region.dataStart;
  const span = stripeSpan(style, "Row", which, row - base);
  if (!span) return undefined;
  return { ...region, r0: base + span[0], r1: Math.min(region.dataEnd, base + span[1]) };
}

function columnStripeArea(
  style: XlsxTableStyle,
  which: "first" | "second",
  region: TableRegion,
  options: TableOptions,
  col: number,
): Area | undefined {
  if (!options.columnStripes) return undefined;
  const span = stripeSpan(style, "Column", which, col - region.c0);
  if (!span) return undefined;
  return {
    r0: region.dataStart,
    r1: region.dataEnd,
    c0: region.c0 + span[0],
    c1: Math.min(region.c1, region.c0 + span[1]),
  };
}

type AreaResolver = (
  style: XlsxTableStyle,
  region: TableRegion,
  options: TableOptions,
  row: number,
  col: number,
) => Area | undefined;

const headerArea = (t: TableRegion): Area => ({ ...t, r1: t.dataStart - 1 });
const totalArea = (t: TableRegion): Area => ({ ...t, r0: t.dataEnd + 1 });
const firstCol = (a: Area): Area => ({ ...a, c1: a.c0 });
const lastCol = (a: Area): Area => ({ ...a, c0: a.c1 });

const AREA_RESOLVERS: Record<ElementType, AreaResolver> = {
  wholeTable: (_s, t) => t,
  firstColumnStripe: (s, t, o, _r, c) => columnStripeArea(s, "first", t, o, c),
  secondColumnStripe: (s, t, o, _r, c) => columnStripeArea(s, "second", t, o, c),
  firstRowStripe: (s, t, o, r) => rowStripeArea(s, "first", t, o, r),
  secondRowStripe: (s, t, o, r) => rowStripeArea(s, "second", t, o, r),
  lastColumn: (_s, t, o) => (o.lastColumn ? lastCol(t) : undefined),
  firstColumn: (_s, t, o) => (o.firstColumn ? firstCol(t) : undefined),
  headerRow: (_s, t) => headerArea(t),
  totalRow: (_s, t) => totalArea(t),
  firstHeaderCell: (_s, t, o) => (o.firstColumn ? firstCol(headerArea(t)) : undefined),
  lastHeaderCell: (_s, t, o) => (o.lastColumn ? lastCol(headerArea(t)) : undefined),
  firstTotalCell: (_s, t, o) => (o.firstColumn ? firstCol(totalArea(t)) : undefined),
  lastTotalCell: (_s, t, o) => (o.lastColumn ? lastCol(totalArea(t)) : undefined),
};

/** Formatting for one table cell, remembering which element supplied each edge. */
export interface TableCellFormat extends Omit<XlsxTableElementFormat, "borders"> {
  edges: Partial<Record<EdgeName, { side: XlsxBorderSide; rank: number }>>;
}

function areaEdges(
  borders: NonNullable<XlsxTableElementFormat["borders"]>,
  area: Area,
  row: number,
  col: number,
): Partial<Record<EdgeName, XlsxBorderSide | undefined>> {
  return {
    top: row === area.r0 ? borders.top : borders.horizontal,
    bottom: row === area.r1 ? borders.bottom : borders.horizontal,
    left: col === area.c0 ? borders.left : borders.vertical,
    right: col === area.c1 ? borders.right : borders.vertical,
  };
}

const EDGE_NAMES: readonly EdgeName[] = ["top", "right", "bottom", "left"];

/** Layers every style element that covers the cell, weakest first. */
export function resolveTableCellFormat(
  style: XlsxTableStyle,
  region: TableRegion,
  options: TableOptions,
  row: number,
  col: number,
): TableCellFormat {
  const out: TableCellFormat = { edges: {} };
  ELEMENT_ORDER.forEach((type, rank) => {
    const format = style.elements[type];
    const area = format && AREA_RESOLVERS[type](style, region, options, row, col);
    if (!format || !area) return;
    if (row < area.r0 || row > area.r1 || col < area.c0 || col > area.c1) return;
    const { borders, ...rest } = format;
    Object.assign(out, rest);
    if (!borders) return;
    const edges = areaEdges(borders, area, row, col);
    for (const name of EDGE_NAMES) {
      const side = edges[name];
      if (side) out.edges[name] = { side, rank };
    }
  });
  return out;
}

/** Gives a line shared by two neighbours to the stronger element so both cells draw the same one. */
export function reconcileSharedEdge(
  before: TableCellFormat | undefined,
  after: TableCellFormat | undefined,
  beforeEdge: "bottom" | "right",
  afterEdge: "top" | "left",
): void {
  if (!before || !after) return;
  const a = before.edges[beforeEdge];
  const b = after.edges[afterEdge];
  const winner = !a || (b && b.rank > a.rank) ? b : a;
  if (!winner) return;
  before.edges[beforeEdge] = winner;
  after.edges[afterEdge] = winner;
}

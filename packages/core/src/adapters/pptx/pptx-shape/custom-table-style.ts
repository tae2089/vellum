import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import { findDirectXmlChildren } from "../pptx-font-utils.js";
import { cellPaint, parseTableBorder } from "../pptx-table-paint.js";
import {
  type PptxThemeColors,
  parseGradientFill,
  parsePatternFill,
  resolveDrawingColor,
} from "../pptx-theme.js";
import type { PptxTable, PptxTableBorders, PptxTableCell } from "../pptx-types.js";
import { parsePictureBrush } from "./picture-paint.js";
import { parseThemeFormatRef } from "./style-matrix-ref.js";
import { readThemeStyleRelationships } from "./theme-style-matrix.js";

export type PptxTableStyleCatalog = ReadonlyMap<string, string>;
type Relationships = ReadonlyMap<string, string>;
const catalogRelationships = new WeakMap<PptxTableStyleCatalog, Relationships>();

export function readPptxTableStyleCatalog(
  xml: string,
  rels?: Relationships,
): PptxTableStyleCatalog {
  const styles = new Map<string, string>();
  for (const style of matchTagBlocks(xml, "a:tblStyle")) {
    const id = getXmlAttr(style.header, "styleId")?.trim().toUpperCase();
    if (id) styles.set(id, style.body);
  }
  if (rels) catalogRelationships.set(styles, rels);
  return styles;
}

const regions = [
  "wholeTbl",
  "band1H",
  "band2H",
  "band1V",
  "band2V",
  "firstCol",
  "lastCol",
  "firstRow",
  "lastRow",
  "nwCell",
  "neCell",
  "swCell",
  "seCell",
] as const;
type Region = (typeof regions)[number];
type Fill = Pick<PptxTableCell, "fillColor" | "fillGradient" | "fillImagePath" | "noFill">;
type TextStyle = Pick<PptxTableCell, "styleTextColor" | "styleBold">;
type Border = ReturnType<typeof parseTableBorder>;
interface RegionFormat {
  fill?: Fill;
  text: TextStyle;
  edges: Partial<Record<"left" | "right" | "top" | "bottom" | "insideH" | "insideV", Border>>;
}

function parseTriState(value: string | null): boolean | undefined {
  if (value === "on" || value === "1" || value === "true") return true;
  if (value === "off" || value === "0" || value === "false") return false;
}

function parseStyleText(xml: string, theme: PptxThemeColors): TextStyle {
  const tag = matchTagBlocks(xml, "a:tcTxStyle")[0];
  if (!tag) return {};
  const styleTextColor = resolveDrawingColor(tag.body, theme);
  const styleBold = parseTriState(getXmlAttr(tag.header, "b"));
  return {
    ...(styleTextColor ? { styleTextColor } : {}),
    ...(styleBold !== undefined ? { styleBold } : {}),
  };
}

function hasFill(fill: Fill): boolean {
  return Boolean(fill.noFill || fill.fillColor || fill.fillGradient || fill.fillImagePath);
}

function parseRegionBorder(xml: string, theme: PptxThemeColors): Border {
  if (matchTagBlocks(xml, "a:ln").length) return parseTableBorder(xml, "a:ln", theme);
  const ref = parseThemeFormatRef(xml, "a:lnRef", "line", theme).format;
  return ref ? parseTableBorder(ref.xml, "a:ln", ref.theme) : undefined;
}

function parseRegionFill(xml: string, theme: PptxThemeColors): Fill {
  const inline = matchTagBlocks(xml, "a:fill")[0];
  if (inline) return cellPaint(inline.body, theme);
  const ref = parseThemeFormatRef(xml, "a:fillRef", "fill", theme).format;
  return ref ? cellPaint(ref.xml, ref.theme, readThemeStyleRelationships(theme)) : {};
}

function parseRegion(xml: string, theme: PptxThemeColors): RegionFormat {
  const cell = matchTagBlocks(xml, "a:tcStyle")[0]?.body ?? "";
  const bdr = matchTagBlocks(cell, "a:tcBdr")[0]?.body ?? "";
  const edges: RegionFormat["edges"] = {};
  for (const edge of ["left", "right", "top", "bottom", "insideH", "insideV"] as const) {
    const side = matchTagBlocks(bdr, `a:${edge}`)[0];
    if (side) edges[edge] = parseRegionBorder(side.body, theme);
  }
  const fill = parseRegionFill(cell, theme);
  return { edges, text: parseStyleText(xml, theme), ...(hasFill(fill) ? { fill } : {}) };
}

interface CellIndex {
  row: number;
  col: number;
  lastRow: number;
  lastCol: number;
}
function regionsForCell(table: PptxTable, { row, col, lastRow, lastCol }: CellIndex): Region[] {
  const all: Region[] = ["wholeTbl"];
  const firstC = Boolean(table.firstCol && col === 0);
  const lastC = Boolean(table.lastCol && col === lastCol);
  const firstR = Boolean(table.firstRow && row === 0);
  const lastR = Boolean(table.lastRow && row === lastRow);
  if (table.bandCol && !firstC && !lastC)
    all.push((col - Number(Boolean(table.firstCol))) % 2 ? "band2V" : "band1V");
  if (table.bandRow && !firstR && !lastR)
    all.push((row - Number(Boolean(table.firstRow))) % 2 ? "band2H" : "band1H");
  if (firstC) all.push("firstCol");
  if (lastC) all.push("lastCol");
  if (firstR) all.push("firstRow");
  if (lastR) all.push("lastRow");
  const corners = [
    [firstR, firstC, "nwCell"],
    [firstR, lastC, "neCell"],
    [lastR, firstC, "swCell"],
    [lastR, lastC, "seCell"],
  ] as const;
  return all.concat(
    corners.filter(([rowActive, colActive]) => rowActive && colActive).map((entry) => entry[2]),
  );
}

function mergeBorders(
  target: PptxTableBorders,
  { edges }: RegionFormat,
  region: Region,
  at: CellIndex,
) {
  const corner = region.endsWith("Cell");
  const singleRow = corner || region === "firstRow" || region === "lastRow";
  const singleCol = corner || region === "firstCol" || region === "lastCol";
  const left = singleCol || at.col === 0 ? edges.left : edges.insideV;
  const right = singleCol || at.col === at.lastCol ? edges.right : edges.insideV;
  const top = singleRow || at.row === 0 ? edges.top : edges.insideH;
  const bottom = singleRow || at.row === at.lastRow ? edges.bottom : edges.insideH;
  if (left !== undefined) target.left = left;
  if (right !== undefined) target.right = right;
  if (top !== undefined) target.top = top;
  if (bottom !== undefined) target.bottom = bottom;
}

function styledCell(
  cell: PptxTableCell,
  table: PptxTable,
  at: CellIndex,
  formats: ReadonlyMap<Region, RegionFormat>,
): PptxTableCell {
  let fill: Fill = {};
  const text: TextStyle = { styleBold: false };
  const borders: PptxTableBorders = {};
  for (const region of regionsForCell(table, at)) {
    const format = formats.get(region);
    if (!format) continue;
    if (format.fill) fill = format.fill;
    Object.assign(text, format.text);
    mergeBorders(borders, format, region, at);
  }
  return {
    ...(!hasFill(cell) ? fill : {}),
    ...text,
    ...cell,
    ...(Object.keys(borders).length ? { borders: { ...borders, ...cell.borders } } : {}),
  };
}

const fillTags = new Set([
  "a:noFill",
  "a:solidFill",
  "a:gradFill",
  "a:blipFill",
  "a:pattFill",
  "a:grpFill",
]);

function findFill(xml: string) {
  return findDirectXmlChildren(xml).find((child) => fillTags.has(child.tag));
}

function styleBackgroundFill(style: string | undefined) {
  const background = findDirectXmlChildren(style ?? "").find((child) => child.tag === "a:tblBg");
  const fill = findDirectXmlChildren(background?.body ?? "").find(
    (child) => child.tag === "a:fill",
  );
  return findFill(fill?.body ?? "");
}

/** Only a missing direct fill can inherit a fill from the table style. */
function backgroundPaint(
  properties: string,
  style: string | undefined,
  theme: PptxThemeColors,
  directRels?: Relationships,
  styleRels?: Relationships,
): Pick<
  PptxTable,
  "backgroundColor" | "backgroundGradient" | "backgroundImage" | "backgroundPattern"
> {
  const direct = findFill(properties);
  const fill = direct ?? styleBackgroundFill(style);
  if (fill?.tag === "a:solidFill") {
    const color = resolveDrawingColor(fill.body, theme);
    if (color) return { backgroundColor: color };
  }
  if (fill?.tag === "a:gradFill") {
    const gradient = parseGradientFill(
      `<a:gradFill ${fill.attrs}>${fill.body}</a:gradFill>`,
      theme,
    );
    if (gradient) return { backgroundGradient: gradient };
  }
  if (fill?.tag === "a:blipFill") {
    const image = parsePictureBrush(
      `<a:blipFill>${fill.body}</a:blipFill>`,
      direct ? directRels : styleRels,
    );
    if (image) return { backgroundImage: image };
  }
  if (fill?.tag === "a:pattFill") {
    const pattern = parsePatternFill(`<a:pattFill ${fill.attrs}>${fill.body}</a:pattFill>`, theme);
    if (pattern) return { backgroundPattern: pattern.pattern };
  }
  return {};
}

export function applyPptxTableStyle(
  table: PptxTable,
  tableProperties: string,
  theme: PptxThemeColors,
  catalog?: PptxTableStyleCatalog,
  rels?: Relationships,
): PptxTable {
  const inline = matchTagBlocks(tableProperties, "a:tableStyle")[0];
  const xml = inline?.body ?? catalog?.get(table.tableStyleId?.trim().toUpperCase() ?? "");
  const styleRels = inline || !catalog ? rels : catalogRelationships.get(catalog);
  table = { ...table, ...backgroundPaint(tableProperties, xml, theme, rels, styleRels) };
  if (xml === undefined || !table.cells) return table;
  const formats = new Map<Region, RegionFormat>();
  for (const name of regions) {
    const region = matchTagBlocks(xml, `a:${name}`)[0];
    if (region) formats.set(name, parseRegion(region.body, theme));
  }
  const lastRow = table.cells.length - 1;
  const lastCol = Math.max(...table.cells.map((row) => row.length)) - 1;
  const cells = table.cells.map((cells, row) =>
    cells.map((cell, col) => styledCell(cell, table, { row, col, lastRow, lastCol }, formats)),
  );
  return { ...table, cells, customStyle: true };
}

import type { LayoutCell } from "./docx-layout-types.js";
import { borderDash, borderStrokes } from "./docx-table/border-lines.js";
import type {
  DocxBorderStyle,
  DocxTableBorderSide,
  DocxTableBorders,
  DocxTextDirection,
} from "./docx-types.js";
import { getXmlAttr, matchTagBlocks, normalizeHexColor } from "./docx-xml.js";

export type TableBorderEdgeKey = keyof DocxTableBorders | "insideH" | "insideV";
export type RawTableBorders = Partial<Record<TableBorderEdgeKey, DocxTableBorderSide>>;

const DEFAULT_VISIBLE_COLOR = "#111827";
const DEFAULT_FALLBACK_COLOR = "#cbd5e1";
const DEFAULT_FALLBACK_SIZE_PT = 0.75;

function normalizeBorderStyle(rawVal: string | null): DocxBorderStyle {
  const val = rawVal?.toLowerCase() ?? "single";
  if (val === "none" || val === "nil") return val;
  const named = STYLE_NAMES[val];
  if (named) return named;
  // "thinThickThin..." also starts with "thinThick", so the longer name goes first.
  if (val.startsWith("thinthickthin")) return "thinThickThin";
  if (val.startsWith("thinthick")) return "thinThick";
  if (val.startsWith("thickthin")) return "thickThin";
  if (val.includes("double")) return "double";
  if (val.includes("dot")) return val === "dashdotstroked" ? "dashed" : "dotted";
  return val.includes("dash") ? "dashed" : "single";
}

const STYLE_NAMES: Record<string, DocxBorderStyle> = {
  triple: "triple",
  wave: "wave",
  doublewave: "doubleWave",
  threedemboss: "emboss",
  threedengrave: "engrave",
  outset: "outset",
  inset: "inset",
  dotdash: "dashDot",
  dotdotdash: "dashDotDot",
};

function parseSingleBorderSide(
  bordersXml: string,
  tags: readonly string[],
): DocxTableBorderSide | undefined {
  for (const tag of tags) {
    const edge = matchTagBlocks(bordersXml, tag)[0];
    if (!edge) continue;
    const style = normalizeBorderStyle(getXmlAttr(edge.header, "w:val"));
    if (style === "none" || style === "nil") {
      return { style, color: "transparent", sizePt: 0 };
    }
    const color = normalizeHexColor(getXmlAttr(edge.header, "w:color")) ?? DEFAULT_VISIBLE_COLOR;
    const szEighths = Number.parseInt(getXmlAttr(edge.header, "w:sz") ?? "", 10);
    const sizePt =
      Number.isFinite(szEighths) && szEighths > 0
        ? Math.max(0.5, szEighths / 8)
        : DEFAULT_FALLBACK_SIZE_PT;
    return { style, color, sizePt };
  }
  return undefined;
}

/** Parses per-side table/cell border definitions preserving explicit `none`/`nil` (#1463, #1584). */
export function parseRawTableBorders(bordersXml: string | undefined): RawTableBorders | undefined {
  if (!bordersXml) return undefined;
  const out: RawTableBorders = {};
  const map: Array<[TableBorderEdgeKey, readonly string[]]> = [
    ["top", ["w:top"]],
    ["bottom", ["w:bottom"]],
    ["left", ["w:left", "w:start"]],
    ["right", ["w:right", "w:end"]],
    ["diagonalDown", ["w:tl2br"]],
    ["diagonalUp", ["w:tr2bl"]],
    ["insideH", ["w:insideH"]],
    ["insideV", ["w:insideV"]],
  ];
  let found = false;
  for (const [key, tags] of map) {
    const side = parseSingleBorderSide(bordersXml, tags);
    if (side) {
      out[key] = side;
      found = true;
    }
  }
  return found ? out : undefined;
}

export function isVisibleBorderSide(
  side: DocxTableBorderSide | undefined,
): side is DocxTableBorderSide {
  return Boolean(side && side.style !== "none" && side.style !== "nil" && side.sizePt > 0);
}

/** Resolves effective per-side cell borders from `w:tcBorders` overriding `w:tblBorders`. */
export function resolveCellEffectiveBorders(params: {
  tcBorders?: RawTableBorders;
  tblBorders?: RawTableBorders;
  hasTblBordersTag: boolean;
  hasTcBordersTag: boolean;
  rowIdx: number;
  lastRowIdx: number;
  colStart: number;
  colEnd: number;
  totalCols: number;
  /** Top and bottom edges a row exception sets, over the table's (#2762). */
  rowEdges?: RawTableBorders;
}): DocxTableBorders | undefined {
  const { tcBorders, tblBorders, hasTblBordersTag, hasTcBordersTag } = params;
  if (!hasTblBordersTag && !hasTcBordersTag) return undefined;
  const tblTop = params.rowIdx === 0 ? tblBorders?.top : tblBorders?.insideH;
  const tblBot = params.rowIdx === params.lastRowIdx ? tblBorders?.bottom : tblBorders?.insideH;
  const tblLeft = params.colStart === 0 ? tblBorders?.left : tblBorders?.insideV;
  const tblRight = params.colEnd >= params.totalCols ? tblBorders?.right : tblBorders?.insideV;
  const borders: DocxTableBorders = {};
  const top = tcBorders?.top ?? params.rowEdges?.top ?? tblTop;
  const bottom = tcBorders?.bottom ?? params.rowEdges?.bottom ?? tblBot;
  const left = tcBorders?.left ?? tblLeft;
  const right = tcBorders?.right ?? tblRight;
  if (tcBorders?.diagonalDown) borders.diagonalDown = tcBorders.diagonalDown;
  if (tcBorders?.diagonalUp) borders.diagonalUp = tcBorders.diagonalUp;
  if (top) borders.top = top;
  if (bottom) borders.bottom = bottom;
  if (left) borders.left = left;
  if (right) borders.right = right;
  return borders;
}

/** Returns first visible border edge summary for legacy `borderColor`/`borderSizePt` fields. */
export function firstVisibleBorderSummary(borders: DocxTableBorders | undefined): {
  borderColor?: string;
  borderSizePt?: number;
} {
  if (!borders) return {};
  for (const side of [borders.top, borders.bottom, borders.left, borders.right]) {
    if (isVisibleBorderSide(side)) {
      return { borderColor: side.color, borderSizePt: side.sizePt };
    }
  }
  return {};
}

export function rawToDocxTableBorders(
  raw: RawTableBorders | undefined,
): DocxTableBorders | undefined {
  if (!raw) return undefined;
  const out: DocxTableBorders = {};
  if (raw.top) out.top = raw.top;
  if (raw.bottom) out.bottom = raw.bottom;
  if (raw.left) out.left = raw.left;
  if (raw.right) out.right = raw.right;
  return Object.keys(out).length > 0 ? out : undefined;
}

function getEffectiveBordersForDraw(cell: LayoutCell): DocxTableBorders {
  if (cell.borders !== undefined) return cell.borders;
  const fallback: DocxTableBorderSide = {
    style: "single",
    color: cell.borderColor ?? DEFAULT_FALLBACK_COLOR,
    sizePt: cell.borderSizePt ?? DEFAULT_FALLBACK_SIZE_PT,
  };
  return { top: fallback, bottom: fallback, left: fallback, right: fallback };
}

function strokeCanvasSide(
  ctx: CanvasRenderingContext2D,
  side: DocxTableBorderSide,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  inward: 1 | -1,
): void {
  ctx.save();
  ctx.setLineDash(borderDash(side));
  for (const stroke of borderStrokes(side, [ax, ay], [bx, by], inward)) {
    ctx.strokeStyle = stroke.color ?? side.color;
    ctx.lineWidth = stroke.width;
    ctx.beginPath();
    for (const [i, [x, y]] of stroke.points.entries())
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    ctx.stroke();
  }
  ctx.restore();
}

/** Draws per-side cell borders on Canvas 2D, omitting `none`/`nil` sides (#1463, #1584). */
export function drawCellBordersCanvas(ctx: CanvasRenderingContext2D, cell: LayoutCell): void {
  const b = getEffectiveBordersForDraw(cell);
  const x1 = cell.x;
  const y1 = cell.y;
  const x2 = cell.x + cell.width;
  const y2 = cell.y + cell.height;
  const sides: BorderPath[] = [
    [b.diagonalDown, x1, y1, x2, y2, 1],
    [b.diagonalUp, x2, y1, x1, y2, 1],
    [b.top, x1, y1, x2, y1, 1],
    [b.bottom, x1, y2, x2, y2, -1],
    [b.left, x1, y1, x1, y2, -1],
    [b.right, x2, y1, x2, y2, 1],
  ];
  for (const [side, ax, ay, bx, by, inward] of sides) {
    if (isVisibleBorderSide(side)) strokeCanvasSide(ctx, side, ax, ay, bx, by, inward);
  }
}

type BorderPath = [DocxTableBorderSide | undefined, number, number, number, number, 1 | -1];

function pushPdfSideCmd(
  cmds: string[],
  side: DocxTableBorderSide,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  inward: 1 | -1,
  hexToRgb: (hex: string) => [number, number, number],
): void {
  const dash = `[${borderDash(side)
    .map((n) => n.toFixed(1))
    .join(" ")}] 0 d`;
  // PDF's y axis points up, which mirrors which side of the line is inside the cell.
  const strokes = borderStrokes(side, [ax, ay], [bx, by], inward === 1 ? -1 : 1, true);
  for (const stroke of strokes) {
    const [r, g, b] = hexToRgb(stroke.color ?? side.color);
    const rgb = `${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} RG`;
    const path = stroke.points
      .map(([x, y], i) => `${x.toFixed(2)} ${y.toFixed(2)} ${i === 0 ? "m" : "l"}`)
      .join(" ");
    cmds.push(`q ${rgb} ${stroke.width.toFixed(2)} w ${dash} ${path} S Q`);
  }
}

/** Emits per-side cell border PDF commands, omitting `none`/`nil` sides (#1463, #1584). */
export function pushCellBordersPdf(
  cmds: string[],
  cell: LayoutCell,
  pageH: number,
  hexToRgb: (hex: string) => [number, number, number],
): void {
  const b = getEffectiveBordersForDraw(cell);
  const x1 = cell.x;
  const x2 = cell.x + cell.width;
  const yTop = pageH - cell.y;
  const yBot = pageH - cell.y - cell.height;
  const sides: BorderPath[] = [
    [b.diagonalDown, x1, yTop, x2, yBot, 1],
    [b.diagonalUp, x2, yTop, x1, yBot, 1],
    [b.top, x1, yTop, x2, yTop, 1],
    [b.bottom, x1, yBot, x2, yBot, -1],
    [b.left, x1, yTop, x1, yBot, -1],
    [b.right, x2, yTop, x2, yBot, 1],
  ];
  for (const [side, ax, ay, bx, by, inward] of sides) {
    if (isVisibleBorderSide(side)) pushPdfSideCmd(cmds, side, ax, ay, bx, by, inward, hexToRgb);
  }
}

/** Normalizes `<w:textDirection w:val="..."/>` for table cells (#1584). */
export function parseCellTextDirection(tcPrXml: string): DocxTextDirection | undefined {
  const td = matchTagBlocks(tcPrXml, "w:textDirection")[0];
  if (!td) return undefined;
  const val = getXmlAttr(td.header, "w:val")?.toLowerCase();
  if (val === "btlr") return "btLr";
  if (val === "tbrl" || val === "tbrlv") return "tbRl";
  if (val === "tblrv" || val === "lrtbv") return "tbLrV";
  return undefined;
}

export function isVerticalTextDirection(
  dir: DocxTextDirection | undefined,
): dir is "btLr" | "tbRl" | "tbLrV" {
  return dir === "btLr" || dir === "tbRl" || dir === "tbLrV";
}

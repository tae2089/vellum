import type { LayoutCell } from "./docx-layout-types.js";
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
  if (
    val.includes("double") ||
    val === "triple" ||
    val.includes("thickthin") ||
    val.includes("thinthick")
  ) {
    return "double";
  }
  if (val.includes("dot"))
    return val === "dashdot" || val === "dashdotstroked" ? "dashed" : "dotted";
  if (val.includes("dash")) return "dashed";
  return "single";
}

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
): void {
  ctx.save();
  ctx.strokeStyle = side.color;
  if (side.style === "double") {
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy) || 1;
    const gap = Math.max(1.5, side.sizePt * 0.9);
    const ox = (-dy / len) * (gap / 2);
    const oy = (dx / len) * (gap / 2);
    ctx.lineWidth = Math.max(0.5, side.sizePt * 0.45);
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(ax + ox, ay + oy);
    ctx.lineTo(bx + ox, by + oy);
    ctx.moveTo(ax - ox, ay - oy);
    ctx.lineTo(bx - ox, by - oy);
    ctx.stroke();
    ctx.restore();
    return;
  }
  ctx.lineWidth = side.sizePt;
  if (side.style === "dashed") {
    ctx.setLineDash([Math.max(3, side.sizePt * 3), Math.max(2, side.sizePt * 2)]);
  } else if (side.style === "dotted") {
    ctx.setLineDash([Math.max(1, side.sizePt), Math.max(2, side.sizePt * 1.5)]);
  } else {
    ctx.setLineDash([]);
  }
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(bx, by);
  ctx.stroke();
  ctx.restore();
}

/** Draws per-side cell borders on Canvas 2D, omitting `none`/`nil` sides (#1463, #1584). */
export function drawCellBordersCanvas(ctx: CanvasRenderingContext2D, cell: LayoutCell): void {
  const b = getEffectiveBordersForDraw(cell);
  const x1 = cell.x;
  const y1 = cell.y;
  const x2 = cell.x + cell.width;
  const y2 = cell.y + cell.height;
  const sides: Array<[DocxTableBorderSide | undefined, number, number, number, number]> = [
    [b.diagonalDown, x1, y1, x2, y2],
    [b.diagonalUp, x2, y1, x1, y2],
    [b.top, x1, y1, x2, y1],
    [b.bottom, x1, y2, x2, y2],
    [b.left, x1, y1, x1, y2],
    [b.right, x2, y1, x2, y2],
  ];
  for (const [side, ax, ay, bx, by] of sides) {
    if (isVisibleBorderSide(side)) strokeCanvasSide(ctx, side, ax, ay, bx, by);
  }
}

function pushPdfSideCmd(
  cmds: string[],
  side: DocxTableBorderSide,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  hexToRgb: (hex: string) => [number, number, number],
): void {
  const [r, g, b] = hexToRgb(side.color);
  const rgb = `${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} RG`;
  if (side.style === "double") {
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy) || 1;
    const gap = Math.max(1.5, side.sizePt * 0.9);
    const ox = (-dy / len) * (gap / 2);
    const oy = (dx / len) * (gap / 2);
    const w = Math.max(0.5, side.sizePt * 0.45);
    cmds.push(
      `q ${rgb} ${w.toFixed(2)} w [] 0 d ${(ax + ox).toFixed(2)} ${(ay + oy).toFixed(2)} m ${(bx + ox).toFixed(2)} ${(by + oy).toFixed(2)} l ${(ax - ox).toFixed(2)} ${(ay - oy).toFixed(2)} m ${(bx - ox).toFixed(2)} ${(by - oy).toFixed(2)} l S Q`,
    );
    return;
  }
  const dash =
    side.style === "dashed"
      ? `[${Math.max(3, side.sizePt * 3).toFixed(1)} ${Math.max(2, side.sizePt * 2).toFixed(1)}] 0 d`
      : side.style === "dotted"
        ? `[${Math.max(1, side.sizePt).toFixed(1)} ${Math.max(2, side.sizePt * 1.5).toFixed(1)}] 0 d`
        : "[] 0 d";
  cmds.push(
    `q ${rgb} ${side.sizePt.toFixed(2)} w ${dash} ${ax.toFixed(2)} ${ay.toFixed(2)} m ${bx.toFixed(2)} ${by.toFixed(2)} l S Q`,
  );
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
  const sides: Array<[DocxTableBorderSide | undefined, number, number, number, number]> = [
    [b.diagonalDown, x1, yTop, x2, yBot],
    [b.diagonalUp, x2, yTop, x1, yBot],
    [b.top, x1, yTop, x2, yTop],
    [b.bottom, x1, yBot, x2, yBot],
    [b.left, x1, yTop, x1, yBot],
    [b.right, x2, yTop, x2, yBot],
  ];
  for (const [side, ax, ay, bx, by] of sides) {
    if (isVisibleBorderSide(side)) pushPdfSideCmd(cmds, side, ax, ay, bx, by, hexToRgb);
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

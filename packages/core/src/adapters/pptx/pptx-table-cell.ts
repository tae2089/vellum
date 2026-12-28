import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import { buildPptxFontStack, getThemeFontScheme } from "./pptx-font-utils.js";
import { parsePptxParagraph } from "./pptx-text-parse.js";
import { createPptxTextMeasurer, drawSingleRun } from "./pptx-text-render.js";
import { isVerticalTextBox, parseXmlBool } from "./pptx-text-styles.js";
import { type PptxThemeColors, resolveDrawingColor } from "./pptx-theme.js";
import type {
  PptxBoxInsets,
  PptxParagraph,
  PptxRun,
  PptxTableCell,
  PptxTextBox,
} from "./pptx-types.js";
import {
  layoutPptxTextBoxLines,
  type PptxLaidOutLine,
  type PptxPositionedRun,
} from "./pptx-wrap.js";

export const DEFAULT_PPTX_CELL_MARGIN_PT = 5;
export const DEFAULT_PPTX_CELL_FONT_SIZE = 11;

export interface PptxTableCellRunOverride {
  hasBold?: boolean;
  hasColor?: boolean;
  hasFontSize?: boolean;
}

export interface PptxRichTableCell extends PptxTableCell {
  paragraphs?: PptxParagraph[];
  insets?: PptxBoxInsets;
  runOverrides?: PptxTableCellRunOverride[][];
}

function parseCellMarginPt(header: string, attr: string): number | undefined {
  const raw = getXmlAttr(header, attr);
  if (raw === null) return undefined;
  const val = Number.parseFloat(raw);
  return Number.isFinite(val) ? Math.max(0, val / 12700) : undefined;
}

/** Parses `<a:tcPr>` cell margins (`marL`, `marR`, `marT`, `marB`) from EMU to pt (#1678). */
export function parsePptxTableCellMargins(tcPrHeader: string): PptxBoxInsets | undefined {
  const left = parseCellMarginPt(tcPrHeader, "marL");
  const right = parseCellMarginPt(tcPrHeader, "marR");
  const top = parseCellMarginPt(tcPrHeader, "marT");
  const bottom = parseCellMarginPt(tcPrHeader, "marB");
  if (left === undefined && right === undefined && top === undefined && bottom === undefined) {
    return undefined;
  }
  const d = DEFAULT_PPTX_CELL_MARGIN_PT;
  return { left: left ?? d, right: right ?? d, top: top ?? d, bottom: bottom ?? d };
}

export function resolvePptxTableCellInsets(cell: PptxRichTableCell): PptxBoxInsets {
  const d = DEFAULT_PPTX_CELL_MARGIN_PT;
  return cell.insets ?? { left: d, right: d, top: d, bottom: d };
}

export function hasRichPptxTableCell(cell: PptxRichTableCell): boolean {
  if (cell.insets) return true;
  if (!cell.paragraphs || cell.paragraphs.length === 0) return false;
  if (cell.paragraphs.length > 1) return true;
  const p = cell.paragraphs[0];
  if (!p) return false;
  if (p.runs?.some((run) => run.hyperlink || run.destSlidePath)) return true;
  return Boolean(p.listMarker || (p.runs && p.runs.length > 1) || p.align !== "left");
}

function hasExplicitRunColor(rPrBody: string, theme: PptxThemeColors): boolean {
  const hl = matchTagBlocks(rPrBody, "a:highlight")[0];
  const stripped = hl ? `${rPrBody.slice(0, hl.start)}${rPrBody.slice(hl.end)}` : rPrBody;
  const solid = matchTagBlocks(stripped, "a:solidFill")[0];
  return (
    (solid ? resolveDrawingColor(solid.body, theme) : resolveDrawingColor(stripped, theme)) !== null
  );
}

function nodeHasRenderedText(node: { tag: string; full: string; body: string }): boolean {
  if (node.tag === "a:fld") {
    const header = node.full.slice(0, node.full.indexOf(">"));
    if ((getXmlAttr(header, "type") ?? "").toLowerCase() === "slidenum") return true;
  }
  return matchTagBlocks(node.body, "a:t").some((t) => t.body.length > 0);
}

function collectParagraphRunOverrides(
  paraBody: string,
  theme: PptxThemeColors,
): PptxTableCellRunOverride[] {
  const overrides: PptxTableCellRunOverride[] = [];
  let last: PptxTableCellRunOverride = {};
  for (const node of matchBalancedTags(paraBody, ["a:r", "a:br", "a:fld"])) {
    if (node.tag === "a:br") {
      overrides.push(last);
      continue;
    }
    if (!nodeHasRenderedText(node)) continue;
    const rPr = matchTagBlocks(node.body, "a:rPr")[0];
    if (!rPr) {
      last = {};
      overrides.push(last);
      continue;
    }
    const bold = parseXmlBool(getXmlAttr(rPr.header, "b"));
    const sz = Number.parseInt(getXmlAttr(rPr.header, "sz") ?? "0", 10);
    last = {
      ...(bold !== undefined ? { hasBold: true } : {}),
      ...(sz > 0 ? { hasFontSize: true } : {}),
      ...(hasExplicitRunColor(rPr.body, theme) ? { hasColor: true } : {}),
    };
    overrides.push(last);
  }
  return overrides;
}

/** Parses all paragraphs, runs, bullets/numbering, and alignments inside a table cell (#1678). */
export function parsePptxTableCellParagraphs(
  tcBody: string,
  theme: PptxThemeColors,
  rels?: ReadonlyMap<string, string>,
) {
  const txBody = matchTagBlocks(tcBody, "a:txBody")[0]?.body ?? tcBody;
  const autoCounters = new Map<string, number>();
  const autoTypes = new Map<string, string>();
  const paragraphs: PptxParagraph[] = [];
  const runOverrides: PptxTableCellRunOverride[][] = [];
  const font = getThemeFontScheme(theme)?.minor;
  const baseStyle = () => ({
    fontFamily: font?.latin || undefined,
    eastAsiaFont: font?.ea || undefined,
    csFont: font?.cs || undefined,
    fontSize: DEFAULT_PPTX_CELL_FONT_SIZE,
    bold: false,
    color: "#0f172a",
    align: "left" as const,
  });
  for (const p of matchTagBlocks(txBody, "a:p")) {
    const parsed = parsePptxParagraph(
      p.full,
      theme,
      1,
      autoCounters,
      baseStyle,
      1,
      autoTypes,
      rels,
    );
    if (!parsed) continue;
    paragraphs.push(parsed);
    runOverrides.push(collectParagraphRunOverrides(p.body, theme));
  }
  return { text: paragraphs.map((p) => p.text).join("\n"), paragraphs, runOverrides };
}

function applyRunDefaults(
  run: PptxRun,
  ov: PptxTableCellRunOverride | undefined,
  fontSize: number,
  bold: boolean,
  color: string,
): PptxRun {
  if (!ov) return run;
  return {
    ...run,
    fontSize: ov.hasFontSize ? run.fontSize : fontSize,
    bold: ov.hasBold ? run.bold : bold,
    color: ov.hasColor ? run.color : color,
  };
}

function resolveCellParagraphs(
  cell: PptxRichTableCell,
  fontSize: number,
  bold: boolean,
  color: string,
): PptxParagraph[] {
  if (!cell.paragraphs || cell.paragraphs.length === 0) {
    return [
      {
        text: cell.text,
        fontSize,
        bold,
        color,
        align: cell.align ?? "left",
        runs: [
          {
            text: cell.text,
            fontSize,
            bold,
            ...(cell.italic ? { italic: true } : {}),
            color,
          },
        ],
      },
    ];
  }
  return cell.paragraphs.map((para, pIdx) => {
    const pOv = cell.runOverrides?.[pIdx];
    const hasOv = Boolean(pOv && pOv.length > 0);
    const runs = para.runs?.map((r, rIdx) =>
      hasOv ? applyRunDefaults(r, pOv?.[rIdx], fontSize, bold, color) : r,
    );
    const first = runs?.[0];
    return {
      ...para,
      fontSize: first?.fontSize ?? (hasOv ? fontSize : para.fontSize),
      bold: first?.bold ?? (hasOv ? bold : para.bold),
      color: first?.color ?? (hasOv ? color : para.color),
      ...(runs ? { runs } : {}),
    };
  });
}

export function buildPptxTableCellTextBox(
  cell: PptxRichTableCell,
  x: number,
  y: number,
  w: number,
  h: number,
  fontSize: number,
  bold: boolean,
  color: string,
): PptxTextBox {
  const defaultBold = cell.styleBold ?? bold;
  const defaultColor = cell.styleTextColor ?? color;
  return {
    x,
    y,
    width: w,
    height: h,
    paragraphs: resolveCellParagraphs(cell, fontSize, defaultBold, defaultColor),
    insets: resolvePptxTableCellInsets(cell),
    anchor: cell.anchor ?? "t",
    ...(cell.vert ? { vert: cell.vert } : {}),
  };
}

export function resolveCellVertAngle(vert: string | undefined): number {
  if (vert === "vert" || vert === "eaVert" || vert === "mongolianVert") return Math.PI / 2;
  return vert === "vert270" ? -Math.PI / 2 : 0;
}

function runFont(sz: number, bold: boolean, italic: boolean | undefined, stack: string): string {
  return `${italic ? "italic " : ""}${bold ? "700" : "400"} ${sz}px ${stack}`;
}

function drawCellRun(
  ctx: CanvasRenderingContext2D,
  run: PptxPositionedRun,
  x: number,
  lineBaselineY: number,
  fontStack: string,
  extraGap: number,
): number {
  if (run.paint || run.letterSpacingPt) {
    return drawSingleRun(ctx, run, x, lineBaselineY, fontStack, extraGap);
  }
  const isSup = (run.baseline ?? 0) > 0;
  const isSub = (run.baseline ?? 0) < 0;
  const sz = isSup || isSub ? run.fontSize * 0.65 : run.fontSize;
  const y = isSup
    ? lineBaselineY - run.fontSize * 0.35
    : isSub
      ? lineBaselineY + run.fontSize * 0.2
      : lineBaselineY;
  const resolvedStack =
    run.fontFamily || run.eastAsiaFont
      ? buildPptxFontStack(run.fontFamily, run.eastAsiaFont, run.text, fontStack)
      : fontStack;
  ctx.font = runFont(sz, run.bold, run.italic, resolvedStack);
  const measure = (s: string) =>
    typeof ctx.measureText === "function" ? ctx.measureText(s).width : run.width;
  const w = measure(run.text) + extraGap * (run.text.match(/ /g)?.length ?? 0);
  if (run.highlightColor) {
    ctx.fillStyle = run.highlightColor;
    ctx.fillRect(x, y - sz * 0.88, w, sz * 1.18);
  }
  ctx.fillStyle = run.color;
  if (extraGap > 0 && run.text.includes(" ")) {
    let cx = x;
    const parts = run.text.split(" ");
    parts.forEach((part, idx) => {
      if (part) {
        ctx.fillText(part, cx, y);
        cx += measure(part);
      }
      if (idx < parts.length - 1) cx += measure(" ") + extraGap;
    });
  } else {
    ctx.fillText(run.text, x, y);
  }
  const strokeH = Math.max(0.75, sz * 0.06);
  if (run.underline) ctx.fillRect(x, y + Math.max(1.2, sz * 0.14), w, strokeH);
  if (run.strike) ctx.fillRect(x, y - sz * 0.28, w, strokeH);
  return w;
}

function enterCellTransform(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  vert: string | undefined,
): boolean {
  if (typeof ctx.save !== "function" || typeof ctx.restore !== "function") return false;
  ctx.save();
  if (
    typeof ctx.beginPath === "function" &&
    typeof ctx.rect === "function" &&
    typeof ctx.clip === "function"
  ) {
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
  }
  const angle = resolveCellVertAngle(vert);
  if (angle !== 0 && typeof ctx.translate === "function" && typeof ctx.rotate === "function") {
    ctx.translate(x + w / 2, y + h / 2);
    ctx.rotate(angle);
    ctx.translate(-(x + w / 2), -(y + h / 2));
  }
  return true;
}

function drawCellLine(
  ctx: CanvasRenderingContext2D,
  line: PptxLaidOutLine,
  maxFont: number,
  defaultFontSize: number,
  defaultColor: string,
  fontStack: string,
): void {
  const baselineY = line.y + maxFont * 0.85;
  if (line.listMarker && line.markerX !== undefined) {
    const mRun = line.runs[0];
    ctx.font = runFont(
      line.bulletFontSize ?? mRun?.fontSize ?? defaultFontSize,
      false,
      false,
      fontStack,
    );
    ctx.fillStyle = line.bulletColor ?? mRun?.color ?? defaultColor;
    ctx.fillText(line.listMarker, line.markerX, baselineY);
  }
  const gaps = line.justifyTargetWidth ? (line.text.trim().match(/ /g)?.length ?? 0) : 0;
  const extraGap =
    gaps > 0 && line.justifyTargetWidth
      ? Math.max(0, (line.justifyTargetWidth - line.width) / gaps)
      : 0;
  let runX = line.x;
  for (const run of line.runs) {
    runX += drawCellRun(ctx, run, runX, baselineY, fontStack, extraGap);
  }
}

/** Renders per-run/per-paragraph styled text, bullets/numbers, and margins inside a PPTX table cell (#1678). */
export function drawPptxTableCellText(
  ctx: CanvasRenderingContext2D,
  cell: PptxRichTableCell,
  x: number,
  y: number,
  w: number,
  h: number,
  defaultFontSize: number,
  defaultBold: boolean,
  defaultColor: string,
  fontStack: string,
): void {
  const box = buildPptxTableCellTextBox(
    cell,
    x,
    y,
    w,
    h,
    defaultFontSize,
    defaultBold,
    defaultColor,
  );
  const lines = layoutPptxTextBoxLines(box, createPptxTextMeasurer(ctx, fontStack));
  const isVert = isVerticalTextBox(cell.vert);
  const layH = isVert ? w : h;
  const oy = isVert ? y + (h - layH) / 2 : y;
  const saved = enterCellTransform(ctx, x, y, w, h, cell.vert);
  const prevBaseline = ctx.textBaseline;
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  for (const line of lines) {
    const maxFont = Math.max(1, ...line.runs.map((r) => r.fontSize));
    if (line.y + maxFont > oy + layH + 2) break;
    drawCellLine(ctx, line, maxFont, defaultFontSize, defaultColor, fontStack);
  }
  ctx.textBaseline = prevBaseline;
  if (saved) ctx.restore();
}

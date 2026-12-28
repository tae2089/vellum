import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { parseXlsxGradientFill, resolveColorTag, resolvePatternFillColor } from "./xlsx-colors.js";
import { differentialFont, differentialFormat } from "./xlsx-dxf.js";
import type {
  XlsxBorderSide,
  XlsxCellBorders,
  XlsxDxfStyle,
  XlsxGradientFill,
  XlsxPatternFill,
} from "./xlsx-types.js";
import { parseUnderline } from "./xlsx-underline.js";

function hasEnabledFlag(body: string, tag: string): boolean {
  const block = matchTagBlocks(body, tag)[0];
  if (!block) return false;
  const val = getXmlAttr(block.header, "val")?.toLowerCase();
  return val !== "0" && val !== "false" && val !== "none";
}

export function parseFontEntry(
  body: string,
  themeSlots: string[],
  indexedColors: readonly string[],
) {
  const szTag = matchTagBlocks(body, "sz")[0];
  const szVal = szTag ? Number.parseFloat(getXmlAttr(szTag.header, "val") ?? "") : Number.NaN;
  const colorTag = matchTagBlocks(body, "color")[0];
  const nameTag = matchTagBlocks(body, "name")[0];
  const fontName = nameTag ? getXmlAttr(nameTag.header, "val") : null;
  const vaTag = matchTagBlocks(body, "vertAlign")[0];
  const vaRaw = vaTag ? getXmlAttr(vaTag.header, "val")?.toLowerCase() : null;
  const fontVertAlign: "superscript" | "subscript" | undefined =
    vaRaw === "superscript" || vaRaw === "subscript" ? vaRaw : undefined;
  return {
    bold: hasEnabledFlag(body, "b"),
    italic: hasEnabledFlag(body, "i"),
    underline: parseUnderline(body),
    strike: hasEnabledFlag(body, "strike"),
    ...(fontName ? { fontName: decodeXmlEntities(fontName) } : {}),
    ...(Number.isFinite(szVal) && szVal > 0 ? { fontSize: szVal } : {}),
    ...(colorTag ? { color: resolveColorTag(colorTag.header, themeSlots, indexedColors) } : {}),
    ...(fontVertAlign ? { fontVertAlign } : {}),
  };
}

export interface ParsedFillEntry {
  fill?: string;
  gradientFill?: XlsxGradientFill;
  patternFill?: XlsxPatternFill;
}

export function parseFillEntry(
  body: string,
  themeSlots: string[],
  indexedColors: readonly string[],
): ParsedFillEntry {
  const pat = matchTagBlocks(body, "patternFill")[0];
  if (pat) {
    const patType = (getXmlAttr(pat.header, "patternType") ?? "").toLowerCase();
    const fgTag = matchTagBlocks(pat.body, "fgColor")[0]?.header;
    const bgTag = matchTagBlocks(pat.body, "bgColor")[0]?.header;
    const fg = resolveColorTag(fgTag, themeSlots, indexedColors);
    const bg = resolveColorTag(bgTag, themeSlots, indexedColors);
    const solid = !patType || patType === "none" || patType === "solid";
    // Fill #1 of every workbook is a bare `gray125` that is reserved rather than chosen.
    const reserved = patType === "gray125" && !fgTag && !bgTag;
    if (solid || reserved) {
      const color = resolvePatternFillColor(patType, fg, bg);
      return color ? { fill: color } : {};
    }
    const patternFill = { type: patType, fg: fg ?? "#000000", bg: bg ?? "#ffffff" };
    return {
      fill: resolvePatternFillColor(patType, patternFill.fg, patternFill.bg),
      patternFill,
    };
  }
  return parseXlsxGradientFill(body, themeSlots, indexedColors) ?? {};
}

function parseBorderSide(
  body: string,
  tag: string,
  themeSlots: string[],
  indexedColors: readonly string[],
): XlsxBorderSide | undefined {
  const block = matchTagBlocks(body, tag)[0];
  if (!block) return undefined;
  const style = (getXmlAttr(block.header, "style") ?? "").toLowerCase();
  if (!style || style === "none") return undefined;
  const colorTag = matchTagBlocks(block.body, "color")[0];
  const color = resolveColorTag(colorTag?.header, themeSlots, indexedColors);
  return { style, ...(color ? { color } : {}) };
}

export function parseBorderEntry(
  borderHeader: string,
  body: string,
  themeSlots: string[],
  indexedColors: readonly string[],
): XlsxCellBorders | undefined {
  const top = parseBorderSide(body, "top", themeSlots, indexedColors);
  const right = parseBorderSide(body, "right", themeSlots, indexedColors);
  const bottom = parseBorderSide(body, "bottom", themeSlots, indexedColors);
  const left = parseBorderSide(body, "left", themeSlots, indexedColors);
  const diagonal = parseBorderSide(body, "diagonal", themeSlots, indexedColors);
  const horizontal = parseBorderSide(body, "horizontal", themeSlots, indexedColors);
  const vertical = parseBorderSide(body, "vertical", themeSlots, indexedColors);
  const diagUpRaw = getXmlAttr(borderHeader, "diagonalUp")?.toLowerCase();
  const diagDownRaw = getXmlAttr(borderHeader, "diagonalDown")?.toLowerCase();
  const diagonalUp = diagUpRaw === "1" || diagUpRaw === "true";
  const diagonalDown = diagDownRaw === "1" || diagDownRaw === "true";
  if (![top, right, bottom, left, diagonal, horizontal, vertical].some(Boolean)) return undefined;
  return {
    ...(top ? { top } : {}),
    ...(right ? { right } : {}),
    ...(bottom ? { bottom } : {}),
    ...(left ? { left } : {}),
    ...(diagonal ? { diagonal } : {}),
    ...(horizontal ? { horizontal } : {}),
    ...(vertical ? { vertical } : {}),
    ...(diagonalUp ? { diagonalUp: true } : {}),
    ...(diagonalDown ? { diagonalDown: true } : {}),
  };
}

export function parseDxfs(
  xml: string,
  formats: ReadonlyMap<number, string>,
  themeSlots: string[],
  indexedColors: readonly string[],
): XlsxDxfStyle[] {
  const block = matchTagBlocks(xml, "dxfs")[0];
  if (!block) return [];
  return matchTagBlocks(block.body, "dxf").map((dxf) => {
    const fontBlock = matchTagBlocks(dxf.body, "font")[0];
    const fillBlock = matchTagBlocks(dxf.body, "fill")[0];
    const font = fontBlock ? parseFontEntry(fontBlock.body, themeSlots, indexedColors) : undefined;
    const fill = fillBlock
      ? parseFillEntry(fillBlock.body, themeSlots, indexedColors).fill
      : undefined;
    const pat = fillBlock ? matchTagBlocks(fillBlock.body, "patternFill")[0] : undefined;
    const dxfBg = pat
      ? resolveColorTag(matchTagBlocks(pat.body, "bgColor")[0]?.header, themeSlots, indexedColors)
      : undefined;
    const resolvedFill = fill ?? dxfBg;
    const border = matchTagBlocks(dxf.body, "border")[0];
    const borders = border
      ? parseBorderEntry(border.header, border.body, themeSlots, indexedColors)
      : undefined;
    const fmt = matchTagBlocks(dxf.body, "numFmt")[0];
    const numFmt = differentialFormat(fmt?.header, formats);
    const flags = buildFontFlags(font);
    return {
      ...(resolvedFill ? { fill: resolvedFill } : {}),
      ...differentialFont(flags, fontBlock?.body),
      ...(borders ? { borders } : {}),
      ...(numFmt ? { numFmt } : {}),
    };
  });
}

export function buildFontFlags(
  font: ReturnType<typeof parseFontEntry> | undefined,
): XlsxDxfStyle & { fontName?: string } {
  if (!font) return {};
  return {
    ...(font.bold ? { bold: true } : {}),
    ...(font.italic ? { italic: true } : {}),
    ...(font.underline ? { underline: font.underline } : {}),
    ...(font.strike ? { strike: true } : {}),
    ...(font.fontSize ? { fontSize: font.fontSize } : {}),
    ...(font.color ? { color: font.color } : {}),
    ...(font.fontVertAlign ? { fontVertAlign: font.fontVertAlign } : {}),
  };
}

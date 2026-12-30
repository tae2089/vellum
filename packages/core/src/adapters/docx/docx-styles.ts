import { parseKerning } from "./docx-para/kerning.js";
import {
  parseExtraRunProps,
  parseLineSpacing,
  parseParaFlowFlags,
  parseShadingFill,
} from "./docx-style-props.js";
import {
  DOCX_MAX_STYLE_DEPTH,
  resolveStyleMap,
  resolveTableStyleMap,
} from "./docx-style-resolve.js";
import { parseComplexScriptProps } from "./docx-table/complex-script.js";
import { parseBorderPatch } from "./docx-table/paragraph-box.js";
import { parseRelativeParaProps } from "./docx-table/relative-style-props.js";
import { parseShadingPattern } from "./docx-table/shading-pattern-props.js";
import { tableStyleFill } from "./docx-table/style-shading.js";
import type { DocxTablePart } from "./docx-table/style-types.js";
import { parseTabPatch } from "./docx-table/tab-stops.js";
import { tableStyleFormat } from "./docx-table/table-style-format.js";
import type { DocxStyleDef, DocxTableStyleDef, DocxTableStyleRegion } from "./docx-types.js";
import { DEFAULT_RUN_STYLE } from "./docx-types.js";
import {
  getXmlAttr,
  isOnValue,
  matchTagBlocks,
  normalizeHexColor,
  parseAlign,
  parseMeasure,
  readToggle,
  type XmlBlock,
} from "./docx-xml.js";

export { DOCX_MAX_STYLE_DEPTH };

function parseIntAttr(xml: string, tag: string, attr: string, perPoint?: number): number {
  const block = matchTagBlocks(xml, tag)[0];
  return parseMeasure(block ? getXmlAttr(block.header, attr) : null, perPoint);
}

/** The fonts a style names, slot by slot. */
function parseStyleFonts(rPr: string): Partial<DocxStyleDef> {
  const fonts = matchTagBlocks(rPr, "w:rFonts")[0]?.header ?? "";
  const fontFamily = getXmlAttr(fonts, "w:ascii") ?? getXmlAttr(fonts, "w:hAnsi");
  const hAnsiFontFamily = getXmlAttr(fonts, "w:hAnsi");
  const eastAsiaFontFamily = getXmlAttr(fonts, "w:eastAsia");
  return {
    ...(fontFamily ? { fontFamily } : {}),
    ...(hAnsiFontFamily ? { hAnsiFontFamily } : {}),
    ...(eastAsiaFontFamily ? { eastAsiaFontFamily } : {}),
  };
}

function parseRunStyleProps(rPr: string): Partial<DocxStyleDef> {
  const szNum = parseIntAttr(rPr, "w:sz", "w:val", 2);
  const colorBlock = matchTagBlocks(rPr, "w:color")[0];
  const rawColor = colorBlock ? getXmlAttr(colorBlock.header, "w:val") : null;
  // "auto" is a setting of its own: it replaces an inherited colour.
  const automatic = rawColor?.toLowerCase() === "auto";
  const color = automatic ? DEFAULT_RUN_STYLE.color : normalizeHexColor(rawColor);
  const bold = readToggle(rPr, "w:b");
  const italic = readToggle(rPr, "w:i");
  const vaBlock = matchTagBlocks(rPr, "w:vertAlign")[0];
  const vaVal = vaBlock ? getXmlAttr(vaBlock.header, "w:val")?.toLowerCase() : null;
  const vertAlign = vaVal === "superscript" || vaVal === "subscript" ? vaVal : undefined;
  const caps = readToggle(rPr, "w:caps");
  const smallCaps = readToggle(rPr, "w:smallCaps");
  const vanish = readToggle(rPr, "w:vanish");
  return {
    ...(Number.isFinite(szNum) && szNum > 0 ? { fontSize: szNum / 2 } : {}),
    ...(bold !== undefined ? { bold } : {}),
    ...(italic !== undefined ? { italic } : {}),
    ...(color ? { color } : {}),
    ...(color === DEFAULT_RUN_STYLE.color ? { colorSource: automatic ? "auto" : "explicit" } : {}),
    ...parseStyleFonts(rPr),
    ...parseKerning(rPr),
    ...(vertAlign ? { vertAlign } : {}),
    ...(caps !== undefined ? { caps } : {}),
    ...(smallCaps !== undefined ? { smallCaps } : {}),
    ...(vanish !== undefined ? { vanish } : {}),
    ...parseExtraRunProps(rPr),
    ...parseComplexScriptProps(rPr),
  };
}

function parseParaIndents(pPr: string): Partial<DocxStyleDef> {
  const leftNum = parseIntAttr(pPr, "w:ind", "w:left");
  const startNum = parseIntAttr(pPr, "w:ind", "w:start");
  const rightNum = parseIntAttr(pPr, "w:ind", "w:right");
  const endNum = parseIntAttr(pPr, "w:ind", "w:end");
  const resolvedLeft = Number.isFinite(leftNum) ? leftNum : startNum;
  const resolvedRight = Number.isFinite(rightNum) ? rightNum : endNum;
  const firstNum = parseIntAttr(pPr, "w:ind", "w:firstLine");
  const hangNum = parseIntAttr(pPr, "w:ind", "w:hanging");
  const firstLineIndent = Number.isFinite(firstNum)
    ? firstNum / 20
    : Number.isFinite(hangNum)
      ? -hangNum / 20
      : undefined;
  return {
    ...(Number.isFinite(resolvedLeft) ? { indentLeft: resolvedLeft / 20 } : {}),
    ...(Number.isFinite(resolvedRight) ? { indentRight: resolvedRight / 20 } : {}),
    ...(firstLineIndent !== undefined ? { firstLineIndent } : {}),
  };
}

function parseParaStyleProps(pPr: string): Partial<DocxStyleDef> {
  const jcBlock = matchTagBlocks(pPr, "w:jc")[0];
  const align = parseAlign(jcBlock ? getXmlAttr(jcBlock.header, "w:val") : null);
  const beforeNum = parseIntAttr(pPr, "w:spacing", "w:before");
  const afterNum = parseIntAttr(pPr, "w:spacing", "w:after");
  const numPr = matchTagBlocks(pPr, "w:numPr")[0]?.body;
  const numId = numPr
    ? getXmlAttr(matchTagBlocks(numPr, "w:numId")[0]?.header ?? "", "w:val")
    : null;
  const ilvlNum = numPr ? parseIntAttr(numPr, "w:ilvl", "w:val") : Number.NaN;
  const paraShading = parseShadingFill(pPr);
  const paraShadingPattern = parseShadingPattern(pPr);
  const paraBorders = parseBorderPatch(pPr);
  const lineSpacing = parseLineSpacing(pPr);
  const tabs = parseTabPatch(pPr);
  return {
    ...(tabs ? { tabs } : {}),
    ...(align ? { align } : {}),
    ...(Number.isFinite(beforeNum) ? { spaceBefore: beforeNum / 20 } : {}),
    ...(Number.isFinite(afterNum) ? { spaceAfter: afterNum / 20 } : {}),
    ...(lineSpacing ? { lineSpacing } : {}),
    ...parseParaFlowFlags(pPr),
    ...parseParaIndents(pPr),
    ...parseRelativeParaProps(pPr),
    ...(paraShading !== undefined ? { paraShading } : {}),
    ...(paraShadingPattern !== undefined ? { paraShadingPattern } : {}),
    ...(paraBorders ? { paraBorders } : {}),
    ...(numId ? { numId } : {}),
    ...(Number.isFinite(ilvlNum) && ilvlNum >= 0 ? { ilvl: ilvlNum } : {}),
  };
}

function headingFromStyle(styleId: string, name: string): number | null {
  const combined = `${styleId} ${name}`.toLowerCase();
  if (/\btitle\b/.test(combined) && !/\bsubtitle\b/.test(combined)) return 1;
  if (/\bsubtitle\b/.test(combined)) return 2;
  const match = /heading\s*(\d+)/.exec(combined);
  if (match) return Math.min(6, Math.max(1, Number.parseInt(match[1] ?? "1", 10)));
  return null;
}

function parseSingleStyleBlock(
  block: XmlBlock,
): { id: string; def: DocxStyleDef; isDefaultPara: boolean } | null {
  const id = getXmlAttr(block.header, "w:styleId");
  if (!id) return null;
  const styleType = getXmlAttr(block.header, "w:type")?.toLowerCase();
  const isDefaultRaw = getXmlAttr(block.header, "w:default")?.toLowerCase();
  const isDefault = isDefaultRaw !== undefined && isOnValue(isDefaultRaw);
  const nameBlock = matchTagBlocks(block.body, "w:name")[0];
  const name = nameBlock ? (getXmlAttr(nameBlock.header, "w:val") ?? "") : "";
  const basedOnBlock = matchTagBlocks(block.body, "w:basedOn")[0];
  const basedOn = basedOnBlock
    ? (getXmlAttr(basedOnBlock.header, "w:val") ?? undefined)
    : undefined;
  const rPr = matchTagBlocks(block.body, "w:rPr")[0]?.body ?? "";
  const pPr = matchTagBlocks(block.body, "w:pPr")[0]?.body ?? "";
  return {
    id,
    isDefaultPara: isDefault && (!styleType || styleType === "paragraph"),
    def: {
      headingLevel: headingFromStyle(id, name),
      ...parseRunStyleProps(rPr),
      ...parseParaStyleProps(pPr),
      ...(basedOn ? { basedOn } : {}),
      ...(isDefault ? { isDefault: true } : {}),
    },
  };
}

function readBorderEdge(
  bordersXml: string,
  tag: string,
): { borderColor?: string; borderSizePt?: number } | null {
  const edge = matchTagBlocks(bordersXml, tag)[0];
  if (!edge) return null;
  const val = getXmlAttr(edge.header, "w:val")?.toLowerCase();
  if (val === "none" || val === "nil") return null;
  const color = normalizeHexColor(getXmlAttr(edge.header, "w:color")) ?? undefined;
  const szEighths = Number.parseInt(getXmlAttr(edge.header, "w:sz") ?? "", 10);
  const borderSizePt =
    Number.isFinite(szEighths) && szEighths > 0 ? Math.max(0.5, szEighths / 8) : undefined;
  if (!color && borderSizePt === undefined) return null;
  return {
    ...(color ? { borderColor: color } : {}),
    ...(borderSizePt !== undefined ? { borderSizePt } : {}),
  };
}

/** Reads first visible border edge color/width from `w:tblBorders` or `w:tcBorders` (#1596). */
export function parseTableBorderEdge(bordersXml: string): {
  borderColor?: string;
  borderSizePt?: number;
} {
  if (!bordersXml) return {};
  for (const tag of ["w:top", "w:bottom", "w:left", "w:right", "w:insideH", "w:insideV"]) {
    const found = readBorderEdge(bordersXml, tag);
    if (found) return found;
  }
  return {};
}

function parseRegionAlignment(xml: string, tcPr: string): DocxTableStyleRegion {
  const pPr = matchTagBlocks(xml, "w:pPr")[0]?.body ?? "";
  const align = parseAlign(getXmlAttr(matchTagBlocks(pPr, "w:jc")[0]?.header ?? "", "w:val"));
  const vAlign = getXmlAttr(matchTagBlocks(tcPr, "w:vAlign")[0]?.header ?? "", "w:val");
  const before = parseIntAttr(pPr, "w:spacing", "w:before");
  const after = parseIntAttr(pPr, "w:spacing", "w:after");
  const lineSpacing = parseLineSpacing(pPr);
  return {
    ...(Number.isFinite(before) ? { spaceBefore: before / 20 } : {}),
    ...(Number.isFinite(after) ? { spaceAfter: after / 20 } : {}),
    ...(lineSpacing ? { lineSpacing } : {}),
    ...(align ? { align } : {}),
    ...(vAlign === "top" || vAlign === "center" || vAlign === "bottom" ? { vAlign } : {}),
  };
}

function parseTableStyleRegion(xml: string): DocxTableStyleRegion {
  const tcPr = matchTagBlocks(xml, "w:tcPr")[0]?.body ?? "";
  const shading = tableStyleFill(tcPr);
  const shadingPattern = parseShadingPattern(tcPr);
  const tcBorders = matchTagBlocks(tcPr, "w:tcBorders")[0]?.body ?? "";
  const tblBorders = matchTagBlocks(xml, "w:tblBorders")[0]?.body ?? "";
  const border = parseTableBorderEdge(tcBorders || tblBorders);
  const rPr = matchTagBlocks(xml, "w:rPr")[0]?.body ?? "";
  const runProps = rPr ? parseRunStyleProps(rPr) : {};
  return {
    ...parseRegionAlignment(xml, tcPr),
    ...tableStyleFormat({
      ...runProps,
      ...parseParaIndents(matchTagBlocks(xml, "w:pPr")[0]?.body ?? ""),
    }),
    ...(shading === undefined ? {} : { shading }),
    ...(shadingPattern === undefined ? {} : { shadingPattern }),
    ...(runProps.bold !== undefined ? { bold: runProps.bold } : {}),
    ...(runProps.italic !== undefined ? { italic: runProps.italic } : {}),
    ...(runProps.color ? { color: runProps.color } : {}),
    ...(runProps.colorSource ? { colorSource: runProps.colorSource } : {}),
    ...(runProps.fontSize !== undefined ? { fontSize: runProps.fontSize } : {}),
    ...border,
  };
}

/** Lower-case `w:tblStylePr` types that differ from their part name. */
const TABLE_PART_TYPES: Record<string, DocxTablePart> = {
  band2horz: "band2H",
  band1vert: "band1V",
  band2vert: "band2V",
};

const TABLE_PARTS: readonly DocxTablePart[] = [
  "lastRow",
  "firstCol",
  "lastCol",
  "nwCell",
  "neCell",
  "swCell",
  "seCell",
];

function parseConditionalRegions(
  blocks: XmlBlock[],
): Pick<DocxTableStyleDef, "firstRow" | "band1H" | "parts"> {
  const out: Pick<DocxTableStyleDef, "firstRow" | "band1H" | "parts"> = {};
  for (const block of blocks) {
    const type = getXmlAttr(block.header, "w:type")?.toLowerCase();
    const region = parseTableStyleRegion(block.body);
    const part =
      TABLE_PART_TYPES[type ?? ""] ?? TABLE_PARTS.find((name) => name.toLowerCase() === type);
    if (part) out.parts = { ...out.parts, [part]: region };
    else if (type === "firstrow") out.firstRow = region;
    else if (type === "band1horz" || type === "band1h") out.band1H = region;
  }
  return out;
}

function parseBandSizes(tblPr: string): Pick<DocxTableStyleDef, "rowBandSize" | "colBandSize"> {
  const rows = parseIntAttr(tblPr, "w:tblStyleRowBandSize", "w:val");
  const cols = parseIntAttr(tblPr, "w:tblStyleColBandSize", "w:val");
  return {
    ...(rows > 0 ? { rowBandSize: rows } : {}),
    ...(cols > 0 ? { colBandSize: cols } : {}),
  };
}

function parseTableStyleBlock(block: XmlBlock): DocxTableStyleDef | null {
  const id = getXmlAttr(block.header, "w:styleId");
  if (!id) return null;
  // The style body without its conditional parts applies to the whole table (#2771).
  const conditional = matchTagBlocks(block.body, "w:tblStylePr");
  const ownXml = conditional.reduce((xml, part) => xml.replace(part.full, ""), block.body);
  const { borderColor: _c, borderSizePt: _s, ...whole } = parseTableStyleRegion(ownXml);
  const tblPr = matchTagBlocks(ownXml, "w:tblPr")[0]?.body ?? "";
  const shading = tableStyleFill(tblPr);
  const border = parseTableBorderEdge(matchTagBlocks(tblPr, "w:tblBorders")[0]?.body ?? "");
  const basedOn = getXmlAttr(matchTagBlocks(block.body, "w:basedOn")[0]?.header ?? "", "w:val");
  return {
    id,
    ...(basedOn ? { basedOn } : {}),
    ...(shading === undefined ? {} : { shading }),
    ...border,
    ...(Object.keys(whole).length > 0 ? { whole } : {}),
    ...parseBandSizes(tblPr),
    ...parseConditionalRegions(conditional),
  };
}

export interface DocxParsedStyles {
  styles: Map<string, DocxStyleDef>;
  tableStyles: Map<string, DocxTableStyleDef>;
  docDefaults: DocxStyleDef;
  defaultParagraphStyleId?: string;
  warnings?: string[];
}

export interface ParseStylesOptions {
  maxDepth?: number;
  warnings?: string[];
}

function collectRawStyles(xml: string): {
  raw: Map<string, DocxStyleDef>;
  tableStyles: Map<string, DocxTableStyleDef>;
  defaultParagraphStyleId?: string;
} {
  const raw = new Map<string, DocxStyleDef>();
  const tableStyles = new Map<string, DocxTableStyleDef>();
  let defaultParagraphStyleId: string | undefined;
  for (const block of matchTagBlocks(xml, "w:style")) {
    const styleType = getXmlAttr(block.header, "w:type")?.toLowerCase();
    if (styleType === "table") {
      const tblDef = parseTableStyleBlock(block);
      if (tblDef) tableStyles.set(tblDef.id, tblDef);
      continue;
    }
    const parsed = parseSingleStyleBlock(block);
    if (!parsed) continue;
    if (parsed.isDefaultPara) defaultParagraphStyleId = parsed.id;
    raw.set(parsed.id, parsed.def);
  }
  return {
    raw,
    tableStyles,
    ...(defaultParagraphStyleId ? { defaultParagraphStyleId } : {}),
  };
}

/** Lets table styles rank themselves below the paragraph style of each cell paragraph (#2777). */
function withParagraphStyles(
  tableStyles: Map<string, DocxTableStyleDef>,
  raw: ReadonlyMap<string, DocxStyleDef>,
  maxDepth: number,
  defaultId: string | undefined,
): Map<string, DocxTableStyleDef> {
  if (tableStyles.size === 0) return tableStyles;
  const own = resolveStyleMap(raw, { headingLevel: null }, maxDepth, []);
  const paragraphStyle = (id: string | null) => own.get(id ?? defaultId ?? "");
  return new Map(Array.from(tableStyles, ([id, def]) => [id, { ...def, paragraphStyle }]));
}

/** Parses `word/styles.xml` including `w:docDefaults`, `w:default`, iterative capped `w:basedOn`, and `w:type="table"` styles (#1397, #1596). */
export function parseStylesWithDefaults(
  xml: string,
  options: ParseStylesOptions = {},
): DocxParsedStyles {
  const defaultsBlock = matchTagBlocks(xml, "w:docDefaults")[0]?.body ?? "";
  const rDef = matchTagBlocks(defaultsBlock, "w:rPrDefault")[0]?.body ?? "";
  const pDef = matchTagBlocks(defaultsBlock, "w:pPrDefault")[0]?.body ?? "";
  const docDefaults: DocxStyleDef = {
    headingLevel: null,
    ...parseRunStyleProps(matchTagBlocks(rDef, "w:rPr")[0]?.body ?? ""),
    ...parseParaStyleProps(matchTagBlocks(pDef, "w:pPr")[0]?.body ?? ""),
  };

  const { raw, tableStyles, defaultParagraphStyleId } = collectRawStyles(xml);
  const warnings = options.warnings ?? [];
  const maxDepth = options.maxDepth ?? DOCX_MAX_STYLE_DEPTH;
  const styles = resolveStyleMap(raw, docDefaults, maxDepth, warnings);
  return {
    styles,
    tableStyles: withParagraphStyles(
      resolveTableStyleMap(tableStyles, maxDepth, warnings),
      raw,
      maxDepth,
      defaultParagraphStyleId,
    ),
    docDefaults,
    ...(defaultParagraphStyleId ? { defaultParagraphStyleId } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

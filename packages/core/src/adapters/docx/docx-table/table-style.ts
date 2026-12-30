import { directProperty } from "../docx-horizontal-merge.js";
import type {
  DocxParagraph,
  DocxStyleDef,
  DocxTableStyleDef,
  DocxTableStyleRegion,
} from "../docx-types.js";
import { getXmlAttr, isOnValue, matchTagBlocks } from "../docx-xml.js";
import { tableStyleFormat } from "./table-style-format.js";

export interface TableLook {
  firstRow: boolean;
  bandRow: boolean;
  bandCol: boolean;
  lastRow: boolean;
  firstCol: boolean;
  lastCol: boolean;
}

/** Which conditional parts `w:tblLook` turns on, from its attributes or the legacy bit mask. */
export function parseTableLookFlags(
  tblPr: string,
  style: DocxTableStyleDef | undefined,
): TableLook {
  const header = matchTagBlocks(tblPr, "w:tblLook")[0]?.header ?? "";
  const valHex = getXmlAttr(header, "w:val");
  const mask = valHex ? Number.parseInt(valHex, 16) : Number.NaN;
  // Without an attribute or a mask, a region is on when the style defines it.
  const flag = (name: string, bit: number, defined: object | undefined, inverted = false) => {
    const attr = getXmlAttr(header, name);
    if (attr !== null) return isOnValue(attr) !== inverted;
    if (Number.isFinite(mask)) return Boolean(mask & bit) !== inverted;
    return Boolean(defined);
  };
  return {
    firstRow: flag("w:firstRow", 0x0020, style?.firstRow),
    lastRow: flag("w:lastRow", 0x0040, style?.parts?.lastRow),
    firstCol: flag("w:firstColumn", 0x0080, style?.parts?.firstCol),
    lastCol: flag("w:lastColumn", 0x0100, style?.parts?.lastCol),
    bandRow: flag("w:noHBand", 0x0200, style?.band1H ?? style?.parts?.band2H, true),
    bandCol: flag("w:noVBand", 0x0400, style?.parts?.band1V ?? style?.parts?.band2V, true),
  };
}

export interface CellPosition {
  row: number;
  lastRow: number;
  colStart: number;
  colEnd: number;
  totalCols: number;
}

function cornerLayers(
  parts: DocxTableStyleDef["parts"],
  edges: { top: boolean; bottom: boolean; left: boolean; right: boolean },
) {
  const { top, bottom, left, right } = edges;
  return [
    top && left ? parts?.nwCell : undefined,
    top && right ? parts?.neCell : undefined,
    bottom && left ? parts?.swCell : undefined,
    bottom && right ? parts?.seCell : undefined,
  ];
}

function conditionalLayers(style: DocxTableStyleDef, look: TableLook, at: CellPosition) {
  const edges = {
    top: look.firstRow && at.row === 0,
    bottom: look.lastRow && at.row === at.lastRow,
    left: look.firstCol && at.colStart === 0,
    right: look.lastCol && at.colEnd >= at.totalCols,
  };
  const parts = style.parts;
  // Bands count from the first row or column that is not a header or first column.
  const isSecond = (index: number, size = 1) => Math.floor(index / size) % 2 === 1;
  const rowBand = look.bandRow && !edges.top && !edges.bottom;
  const colBand = look.bandCol && !edges.left && !edges.right;
  const secondRow = isSecond(at.row - Number(look.firstRow), style.rowBandSize);
  const secondCol = isSecond(at.colStart - Number(look.firstCol), style.colBandSize);
  return [
    colBand ? (secondCol ? parts?.band2V : parts?.band1V) : undefined,
    rowBand ? (secondRow ? parts?.band2H : style.band1H) : undefined,
    edges.top ? style.firstRow : undefined,
    edges.bottom ? parts?.lastRow : undefined,
    edges.left ? parts?.firstCol : undefined,
    edges.right ? parts?.lastCol : undefined,
    ...cornerLayers(parts, edges),
  ];
}

/** Whole-table formatting with the cell's conditional regions on top, weakest first. */
export function cellRegion(
  style: DocxTableStyleDef | undefined,
  look: TableLook,
  at: CellPosition,
): DocxTableStyleRegion | undefined {
  if (!style) return undefined;
  const layers = [style.whole, ...conditionalLayers(style, look, at)].filter(
    (layer) => layer !== undefined,
  );
  return layers.length > 0 ? Object.assign({}, ...layers) : undefined;
}

function regionRunProps(region: DocxTableStyleRegion | undefined): Partial<DocxStyleDef> {
  if (!region) return {};
  return {
    ...tableStyleFormat(region),
    ...(region.bold !== undefined ? { bold: region.bold } : {}),
    ...(region.italic !== undefined ? { italic: region.italic } : {}),
    ...(region.color ? { color: region.color } : {}),
    ...(region.colorSource ? { colorSource: region.colorSource } : {}),
    ...(region.fontSize !== undefined ? { fontSize: region.fontSize } : {}),
  };
}

export type CellParagraphFormat = Partial<
  Pick<
    DocxParagraph,
    | "align"
    | "spaceBefore"
    | "spaceAfter"
    | "defaultSpaceAfter"
    | "lineSpacing"
    | "indentLeft"
    | "indentRight"
    | "firstLineIndent"
  >
> & {
  /** For a list paragraph: used only where its numbering level sets no indent (#3712). */
  listIndentLeft?: number;
};

/** The `w:ind` attributes by which a paragraph sets each indent itself. */
const INDENTS = [
  ["indentLeft", /w:(?:left|start|leftChars|startChars)=/],
  ["indentRight", /w:(?:right|end|rightChars|endChars)=/],
  ["firstLineIndent", /w:(?:firstLine|hanging|firstLineChars|hangingChars)=/],
] as const;

/** The table style's indents for a paragraph outside a list that set none itself. */
function indentFormat(
  pPr: string,
  own: DocxStyleDef | undefined,
  region: DocxTableStyleRegion | undefined,
): CellParagraphFormat {
  const format: CellParagraphFormat = {};
  const header = matchTagBlocks(pPr, "w:ind")[0]?.header ?? "";
  if (matchTagBlocks(pPr, "w:numPr").length > 0 || own?.numId !== undefined) {
    const left = region?.indentLeft;
    const stated = own?.indentLeft !== undefined || INDENTS[0][1].test(header);
    if (left !== undefined && !stated) format.listIndentLeft = left;
    return format;
  }
  for (const [key, stated] of INDENTS) {
    const value = region?.[key];
    if (value !== undefined && own?.[key] === undefined && !stated.test(header))
      format[key] = value;
  }
  return format;
}

/** Alignment and spacing the table style gives a paragraph that set none itself. */
function paragraphFormat(
  pPr: string,
  own: DocxStyleDef | undefined,
  region: DocxTableStyleRegion | undefined,
): CellParagraphFormat {
  const spacing = matchTagBlocks(pPr, "w:spacing")[0]?.header ?? "";
  const unset = (attr: string, inherited: unknown) =>
    getXmlAttr(spacing, attr) === null && inherited === undefined;
  const format = indentFormat(pPr, own, region);
  const aligned = matchTagBlocks(pPr, "w:jc").length > 0 || own?.align !== undefined;
  if (region?.align && !aligned) format.align = region.align;
  if (region?.spaceBefore !== undefined && unset("w:before", own?.spaceBefore))
    format.spaceBefore = region.spaceBefore;
  if (region?.spaceAfter !== undefined && unset("w:after", own?.spaceAfter)) {
    format.spaceAfter = region.spaceAfter;
    format.defaultSpaceAfter = false;
  }
  if (region?.lineSpacing && unset("w:line", own?.lineSpacing))
    format.lineSpacing = region.lineSpacing;
  return format;
}

/**
 * Table style formatting for one cell paragraph. A table style ranks below the
 * paragraph style, so whatever that style chain sets itself is left out (#2777).
 */
export function cellParagraphStyle(
  paragraphXml: string,
  style: DocxTableStyleDef | undefined,
  region: DocxTableStyleRegion | undefined,
): { override?: Partial<DocxStyleDef>; format?: CellParagraphFormat } {
  const pPr = directProperty(paragraphXml, "w:pPr", "w:r");
  const id = getXmlAttr(matchTagBlocks(pPr, "w:pStyle")[0]?.header ?? "", "w:val");
  const own = style?.paragraphStyle?.(id);
  const kept = Object.entries(regionRunProps(region)).filter(
    ([key]) => own?.[key as keyof DocxStyleDef] === undefined,
  );
  const format = paragraphFormat(pPr, own, region);
  return {
    ...(kept.length > 0 ? { override: Object.fromEntries(kept) } : {}),
    ...(Object.keys(format).length > 0 ? { format } : {}),
  };
}

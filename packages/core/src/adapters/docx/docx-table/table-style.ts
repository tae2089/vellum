import { directProperty } from "../docx-horizontal-merge.js";
import type {
  DocxAlign,
  DocxStyleDef,
  DocxTableStyleDef,
  DocxTableStyleRegion,
} from "../docx-types.js";
import { getXmlAttr, isOnValue, matchTagBlocks } from "../docx-xml.js";

export interface TableLook {
  firstRow: boolean;
  bandRow: boolean;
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
    bandRow: flag("w:noHBand", 0x0200, style?.band1H, true),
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
  const bodyRow = look.firstRow ? at.row - 1 : at.row;
  const banded = look.bandRow && !edges.top && !edges.bottom && bodyRow % 2 === 0;
  const parts = style.parts;
  return [
    banded ? style.band1H : undefined,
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
    ...(region.bold !== undefined ? { bold: region.bold } : {}),
    ...(region.italic !== undefined ? { italic: region.italic } : {}),
    ...(region.color ? { color: region.color } : {}),
    ...(region.fontSize !== undefined ? { fontSize: region.fontSize } : {}),
  };
}

/**
 * Table style formatting for one cell paragraph. A table style ranks below the
 * paragraph style, so whatever that style chain sets itself is left out (#2777).
 */
export function cellParagraphStyle(
  paragraphXml: string,
  style: DocxTableStyleDef | undefined,
  region: DocxTableStyleRegion | undefined,
): { override?: Partial<DocxStyleDef>; align?: DocxAlign } {
  const pPr = directProperty(paragraphXml, "w:pPr", "w:r");
  const id = getXmlAttr(matchTagBlocks(pPr, "w:pStyle")[0]?.header ?? "", "w:val");
  const own = style?.paragraphStyle?.(id);
  const kept = Object.entries(regionRunProps(region)).filter(
    ([key]) => own?.[key as keyof DocxStyleDef] === undefined,
  );
  const direct = matchTagBlocks(pPr, "w:jc").length > 0;
  const align = direct || own?.align !== undefined ? undefined : region?.align;
  return {
    ...(kept.length > 0 ? { override: Object.fromEntries(kept) } : {}),
    ...(align ? { align } : {}),
  };
}

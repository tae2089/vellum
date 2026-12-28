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
}

/** Which conditional parts `w:tblLook` turns on, from its attributes or the legacy bit mask. */
export function parseTableLookFlags(
  tblPr: string,
  tableStyle: DocxTableStyleDef | undefined,
): TableLook {
  const look = matchTagBlocks(tblPr, "w:tblLook")[0];
  if (!look) {
    return { firstRow: Boolean(tableStyle?.firstRow), bandRow: Boolean(tableStyle?.band1H) };
  }
  const frAttr = getXmlAttr(look.header, "w:firstRow");
  const nhbAttr = getXmlAttr(look.header, "w:noHBand");
  const valHex = getXmlAttr(look.header, "w:val");
  const mask = valHex ? Number.parseInt(valHex, 16) : Number.NaN;
  const firstRow =
    frAttr !== null
      ? isOnValue(frAttr)
      : Number.isFinite(mask)
        ? Boolean(mask & 0x0020)
        : Boolean(tableStyle?.firstRow);
  const bandRow =
    nhbAttr !== null
      ? !isOnValue(nhbAttr)
      : Number.isFinite(mask)
        ? !(mask & 0x0200)
        : Boolean(tableStyle?.band1H);
  return { firstRow, bandRow };
}

/** Whole-table formatting with the conditional region of row `r` on top. */
export function rowRegion(
  style: DocxTableStyleDef | undefined,
  look: TableLook,
  r: number,
): DocxTableStyleRegion | undefined {
  const region = conditionalRegion(style, look, r);
  return style?.whole || region ? { ...style?.whole, ...region } : undefined;
}

function conditionalRegion(
  style: DocxTableStyleDef | undefined,
  look: TableLook,
  r: number,
): DocxTableStyleRegion | undefined {
  if (look.firstRow && r === 0) return style?.firstRow;
  const bodyIndex = look.firstRow ? r - 1 : r;
  const banded = look.bandRow && bodyIndex >= 0 && bodyIndex % 2 === 0;
  return banded ? style?.band1H : undefined;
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

import { directProperty } from "../docx-horizontal-merge.js";
import type { DocxAlign, DocxCellMediaBlock } from "../docx-types.js";
import { getXmlAttr, matchTagBlocks, parseAlign, parseMeasure } from "../docx-xml.js";

/** A cell picture, shape or chart with the placement of the paragraph holding it. */
export type PlacedCellMedia = DocxCellMediaBlock & {
  align?: DocxAlign;
  indentPt?: number;
  indentRightPt?: number;
  /** Index of the cell paragraph the block comes before. */
  before?: number;
};

/** A block may already carry the indent its paragraph takes from a style (#3374). */
export function placeInParagraph(
  block: PlacedCellMedia,
  paragraphXml: string,
  styleAlign: DocxAlign | undefined,
): PlacedCellMedia {
  const pPr = directProperty(paragraphXml, "w:pPr", "w:r");
  const header = matchTagBlocks(pPr, "w:ind")[0]?.header ?? "";
  const points = (name: string, other: string) => {
    const twips = parseMeasure(getXmlAttr(header, name) ?? getXmlAttr(header, other));
    return Number.isFinite(twips) ? twips / 20 : undefined;
  };
  const jc = getXmlAttr(matchTagBlocks(pPr, "w:jc")[0]?.header ?? "", "w:val");
  const align = ("align" in block ? block.align : undefined) ?? parseAlign(jc) ?? styleAlign;
  // What the paragraph states itself wins over what came with the block.
  const indentPt = points("w:left", "w:start") ?? block.indentPt;
  const indentRightPt = points("w:right", "w:end") ?? block.indentRightPt;
  return {
    ...block,
    ...(align ? { align } : {}),
    ...(indentPt === undefined ? {} : { indentPt }),
    ...(indentRightPt === undefined ? {} : { indentRightPt }),
  };
}

/** Width and left offset of a media block in a cell's text area (#2863). */
export function mediaBox(block: PlacedCellMedia, areaWidth: number) {
  const indent = block.indentPt ?? 0;
  const room = Math.max(1, areaWidth - indent - (block.indentRightPt ?? 0));
  const scale = block.widthPt > room ? room / block.widthPt : 1;
  const width = block.widthPt * scale;
  const share = block.align === "center" ? 0.5 : block.align === "right" ? 1 : 0;
  return { dx: indent + (room - width) * share, width, height: block.heightPt * scale };
}

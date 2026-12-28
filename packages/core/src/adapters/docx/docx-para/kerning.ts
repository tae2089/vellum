import type { DocxRunStyle } from "../docx-types.js";
import { getXmlAttr, matchTagBlocks, parseMeasure } from "../docx-xml.js";

/** `w:kern`: the size in points from which a font's pairs are kerned; 0 turns it off (#3722). */
export function parseKerning(rPr: string): { kernFromPt?: number } {
  const header = matchTagBlocks(rPr, "w:kern")[0]?.header;
  const size = header ? parseMeasure(getXmlAttr(header, "w:val"), 2) / 2 : Number.NaN;
  return Number.isFinite(size) ? { kernFromPt: size } : {};
}

type Kerned = { fontKerning?: CanvasFontKerning };

/** Word sets letters by their widths alone unless the document asks for kerning. */
export function applyKerning(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  style: Pick<DocxRunStyle, "fontSize" | "kernFromPt">,
): void {
  const from = style.kernFromPt ?? 0;
  (ctx as Kerned).fontKerning = from > 0 && style.fontSize >= from ? "normal" : "none";
}

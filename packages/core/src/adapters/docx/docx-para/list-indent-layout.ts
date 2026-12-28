import { estimateTextWidth, listMarkerWidth } from "../docx-metrics.js";
import { DEFAULT_RUN_STYLE, type DocxParagraph } from "../docx-types.js";

function markerInkShift(para: DocxParagraph): number {
  const align = para.listMarkerAlign;
  if (!para.listMarker || (align !== "center" && align !== "right")) return 0;
  // Without an explicit marker style, the renderer uses regular sans-serif.
  const style = para.listMarkerStyle ?? {
    ...DEFAULT_RUN_STYLE,
    fontFamily: "sans-serif",
    fontSize: para.runs[0]?.style.fontSize ?? para.defaultFontSize ?? 11,
  };
  const width = para.listMarkerImage?.widthPt ?? estimateTextWidth(para.listMarker, style);
  return align === "center" ? width / 2 : width;
}

export function listLineIndents(para: DocxParagraph) {
  const firstDelta = para.firstLineIndent ?? 0;
  const hangingMarker = Boolean(para.listMarker) && firstDelta < 0;
  const naturalMarkerWidth = listMarkerWidth(para, hangingMarker ? 0 : 16);
  const tabAfterMarker = para.listSuffix !== "space" && para.listSuffix !== "nothing";
  // A hanging marker occupies the first-line gutter, not the continuation indent.
  const markerOffset =
    hangingMarker && tabAfterMarker
      ? Math.max(naturalMarkerWidth, -firstDelta)
      : naturalMarkerWidth;
  return {
    firstIndent: para.indentLeft + firstDelta + markerOffset,
    // Without a hanging indent the later lines start at the margin, not after the number.
    baseIndent: para.indentLeft,
    markerOffset: markerOffset + markerInkShift(para),
  };
}

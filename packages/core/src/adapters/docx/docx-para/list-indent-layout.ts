import { listMarkerWidth } from "../docx-metrics.js";
import type { DocxParagraph } from "../docx-types.js";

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
    baseIndent: para.indentLeft + (hangingMarker ? 0 : naturalMarkerWidth),
    markerOffset,
  };
}

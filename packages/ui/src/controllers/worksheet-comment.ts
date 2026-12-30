import type { Annotation } from "@vellum-sdk/core";

// The worksheet renderer already paints a red corner on the page bitmap.
// Preserve the interactive note without painting a second sticky note.
export function isWorksheetComment(annotation: Annotation, mimeType?: string): boolean {
  if (annotation.source === "xlsx-comment") return true;
  return (
    mimeType === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" &&
    annotation.kind.type === "note" &&
    annotation.id.startsWith("xlsx-comment-")
  );
}

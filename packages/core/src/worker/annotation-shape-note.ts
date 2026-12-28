import type { Annotation } from "../annotation-types.js";
import { readAnnotString } from "./pdfium-annot-read.js";
import type { PdfiumModule } from "./pdfium-types.js";

/** A review note written on a drawn shape, which has no text of its own (#2466). */
export type NotedAnnotation = Annotation & { contents?: string };

const SHAPES: ReadonlySet<Annotation["kind"]["type"]> = new Set([
  "rectangle",
  "cloud",
  "arrow",
  "polygon",
]);

export function shapeNote(annotation: NotedAnnotation): string | null {
  return SHAPES.has(annotation.kind.type) && annotation.contents ? annotation.contents : null;
}

/** The `contents` entry for a shape read from a PDF, or nothing to spread. */
export function readShapeNote(
  pdfium: PdfiumModule,
  annot: number,
  kind: Annotation["kind"],
): { contents?: string } {
  const contents = SHAPES.has(kind.type) ? readAnnotString(pdfium, annot, "Contents") : "";
  return contents ? { contents } : {};
}

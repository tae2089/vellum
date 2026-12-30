import type { AnnotationPoint } from "@vellum-sdk/core";

export type AnnotationTool =
  | "select"
  | "highlight"
  | "underline"
  | "strikeOut"
  | "rectangle"
  | "ink"
  | "freeText"
  | "note"
  | "stamp"
  | "signature"
  | "redact";

export interface DraftAnnotation {
  pointerId?: number;
  touchInk?: boolean;
  pageIndex: number;
  tool: Exclude<AnnotationTool, "select" | "note" | "freeText" | "stamp" | "signature">;
  start: AnnotationPoint;
  current: AnnotationPoint;
  points: AnnotationPoint[];
  pressures?: number[];
}

export interface AnnotationPoint {
  x: number;
  y: number;
}

export interface AnnotationRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AnnotationColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

export type AnnotationStatus = "accepted" | "rejected" | "cancelled" | "completed" | "none";

export type AnnotationKind =
  | { type: "highlight"; quads: AnnotationRect[] }
  | { type: "underline"; quads: AnnotationRect[] }
  | { type: "strikeOut"; quads: AnnotationRect[] }
  /** Normalized ratio of page width when `0 < strokeWidth < 1` (e.g. `0.004 ≈ 2.4pt` on a 600pt page); values `>= 1` are treated as PDF points. */
  | { type: "ink"; strokes: AnnotationPoint[][]; strokeWidth: number }
  /** `strokeWidth` is a ratio of page width when `0 < strokeWidth < 1`, or PDF points when `>= 1`. */
  | { type: "rectangle"; strokeWidth: number; fill: AnnotationColor | null }
  | { type: "freeText"; text: string; fontSize: number }
  | { type: "note"; contents: string }
  | { type: "redact"; overlayText: string | null; applied: boolean }
  | { type: "signature"; imageDataUrl: string | null }
  | { type: "stamp"; label: string; imageDataUrl?: string | null; rotationDeg?: number }
  | { type: "watermark"; text: string; opacity: number; rotationDeg: number }
  | {
      type: "arrow";
      start: AnnotationPoint;
      end: AnnotationPoint;
      strokeWidth: number;
      head?: string | null;
      tail?: string | null;
    }
  | { type: "cloud"; strokeWidth: number }
  | { type: "polygon"; vertices: AnnotationPoint[]; strokeWidth: number; closed?: boolean }
  | { type: "callout"; text: string; anchor: AnnotationPoint; knee: AnnotationPoint };

export interface Annotation {
  id: string;
  pageIndex: number;
  rect: AnnotationRect;
  color: AnnotationColor;
  author: string | null;
  createdAt: string | null;
  inReplyTo?: string | null;
  status?: AnnotationStatus | null;
  /** Review note of a shape annotation (square, cloud, arrow, polygon), if it has one. */
  contents?: string;
  /** Structured origin tag (e.g. `"xlsx-comment"` for spreadsheet cell notes already painted in bitmap). */
  source?: "xlsx-comment";
  kind: AnnotationKind;
}

export interface AnnotationHistoryState {
  canUndo: boolean;
  canRedo: boolean;
}

export interface RedactionRegion {
  pageIndex: number;
  rect: AnnotationRect;
}

export type RedactionRemainingKind =
  "note" | "field" | "bookmark" | "link" | "attachment" | "pattern";

export interface RedactionRemainingLocation {
  kind: RedactionRemainingKind;
  /** 0-based page index when the remaining item belongs to a specific page. */
  pageIndex?: number;
}

export interface ApplyRedactionsOptions {
  /** Keep PDF `/Info` and XMP `/Metadata` intact (default `false`: clears both on redaction). */
  preserveMetadata?: boolean;
  /** Extra label/header words to ignore when scanning non-body remaining locations. */
  excludeRemainingTerms?: readonly string[];
  /** Fail closed instead of succeeding with warnings when non-body remaining locations exist. */
  blockOnRemainingLocations?: boolean;
}

export interface RedactionRemovedSecurityInfo {
  algorithm: import("./types.js").PdfEncryptionAlgorithm;
  permissions: import("./types.js").PdfEncryptionPermissions;
  permissionFlags: number;
  hasRestrictions: boolean;
}

export interface RedactionResult {
  pagesModified: number;
  removedObjects: number;
  appliedRegions: number;
  rasterizedPages?: number[];
  warnings?: string[];
  remainingLocations?: RedactionRemainingLocation[];
  /** True when existing encryption had to be removed during redaction because passwords could not be preserved (#3977). */
  securityRemoved?: boolean;
  /** Original encryption algorithm and `/P` permissions to pre-populate the save-time security dialog (#3977). */
  originalEncryption?: RedactionRemovedSecurityInfo;
}

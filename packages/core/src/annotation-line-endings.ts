import type { AnnotationKind } from "./annotation-types.js";

type ArrowKind = Extract<AnnotationKind, { type: "arrow" }>;

function normalizeLineEnding(raw: string | null | undefined): string {
  const trimmed = raw?.trim();
  if (!trimmed || trimmed.toLowerCase() === "none") return "None";
  return trimmed;
}

/** `/LE` names of a line; one drawn here says nothing about its ends and points at `end`. */
export function resolveLineEndings(kind: Pick<ArrowKind, "head" | "tail">): {
  head: string;
  tail: string;
} {
  if (kind.head == null && kind.tail == null) return { head: "None", tail: "OpenArrow" };
  return { head: normalizeLineEnding(kind.head), tail: normalizeLineEnding(kind.tail) };
}

export function isArrowEnding(name: string): boolean {
  return name === "OpenArrow" || name === "ClosedArrow";
}

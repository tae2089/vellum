import type { Annotation, AnnotationColor } from "@vellum/core";

export const DEFAULT_ANNOTATION_COLORS: Record<string, AnnotationColor> = {
  highlight: { r: 250, g: 204, b: 21, a: 110 },
  underline: { r: 37, g: 99, b: 235, a: 255 },
  strikeOut: { r: 220, g: 38, b: 38, a: 255 },
  rectangle: { r: 37, g: 99, b: 235, a: 255 },
  ink: { r: 220, g: 38, b: 38, a: 255 },
  freeText: { r: 17, g: 24, b: 39, a: 255 },
  note: { r: 245, g: 158, b: 11, a: 255 },
  stamp: { r: 22, g: 163, b: 74, a: 255 },
  signature: { r: 17, g: 24, b: 39, a: 255 },
  redact: { r: 220, g: 38, b: 38, a: 255 },
};

export function createAnnotationId(prefix: string, customGenerator?: () => string): string {
  if (customGenerator) return `${prefix}-${customGenerator()}`;
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
    return `${prefix}-${hex}`;
  }
  throw new Error("Cryptographically secure random generator is unavailable for annotation IDs.");
}

export function indexAnnotationsByPage(annotations: Annotation[]): Map<number, Annotation[]> {
  const map = new Map<number, Annotation[]>();
  for (const a of annotations) {
    const list = map.get(a.pageIndex);
    if (list) list.push(a);
    else map.set(a.pageIndex, [a]);
  }
  return map;
}

export function filterAnnotationsList(
  annotations: readonly Annotation[],
  filterType: string,
  filterStatus: string,
  filterAuthor: string,
): Annotation[] {
  const authorNeedle = filterAuthor.trim().toLowerCase();
  return annotations.filter((annot) => {
    if (annot.inReplyTo) return false;
    if (filterType !== "all" && annot.kind.type !== filterType) return false;
    if (filterStatus !== "all") {
      const status = annot.status ?? "none";
      if (status !== filterStatus) return false;
    }
    if (authorNeedle && !(annot.author ?? "").toLowerCase().includes(authorNeedle)) return false;
    return true;
  });
}

export function groupAnnotationReplies(
  annotations: readonly Annotation[],
): Map<string, Annotation[]> {
  const map = new Map<string, Annotation[]>();
  for (const annot of annotations) {
    if (!annot.inReplyTo) continue;
    const list = map.get(annot.inReplyTo) ?? [];
    list.push(annot);
    map.set(annot.inReplyTo, list);
  }
  return map;
}

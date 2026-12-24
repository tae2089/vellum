import type { Annotation } from "@vellum/core";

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

import type { Annotation, AnnotationColor, VellumUiMessages } from "@vellum-sdk/core";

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

export interface FilterAnnotationsOptions {
  maskAuthors?: boolean;
  aliases?: ReadonlyMap<string, string>;
  unknownLabel?: string;
}

function resolveFilterAuthorDisplay(
  author: string | null | undefined,
  options: FilterAnnotationsOptions | undefined,
): string {
  if (!options?.maskAuthors) return author ?? "";
  const unknownLabel = options.unknownLabel ?? "Anonymous";
  const key = (author ?? "").trim();
  if (!key) return unknownLabel;
  return options.aliases?.get(key) ?? unknownLabel;
}

function cycleRepresentative(entry: string, path: ReadonlyMap<string, number>): string {
  const start = path.get(entry);
  if (start === undefined) return entry;
  let root = entry;
  // Compare IDs independently of input order, entry point, and locale.
  for (const [id, index] of path) {
    if (index >= start && id < root) root = id;
  }
  return root;
}

// Resolve each parent chain once without recursing through untrusted XFDF.
// Missing parents become independent cards. Only cycle members can represent a cycle.
function threadRoots(annotations: readonly Annotation[]) {
  const byId = new Map(annotations.map((a) => [a.id, a]));
  const roots = new Map<string, string>();
  for (const mark of annotations) {
    if (roots.has(mark.id)) continue;
    const path = new Map<string, number>();
    let node: Annotation | undefined = mark;
    let root = mark.id;
    while (node && !roots.has(node.id) && !path.has(node.id)) {
      root = node.id;
      path.set(node.id, path.size);
      node = node.inReplyTo ? byId.get(node.inReplyTo) : undefined;
    }
    if (node) root = roots.get(node.id) ?? cycleRepresentative(node.id, path);
    for (const id of path.keys()) roots.set(id, root);
  }
  return roots;
}

function authorSearchKey(value: string): string {
  return value.normalize("NFC").toLowerCase().normalize("NFC");
}

export function filterAnnotationsList(
  annotations: readonly Annotation[],
  filterType: string,
  filterStatus: string,
  filterAuthor: string,
  options?: FilterAnnotationsOptions,
): Annotation[] {
  const roots = threadRoots(annotations);
  const authorNeedle = authorSearchKey(filterAuthor.trim());
  return annotations.filter((annot) => {
    if (roots.get(annot.id) !== annot.id) return false;
    if (filterType !== "all" && annot.kind.type !== filterType) return false;
    if (filterStatus !== "all" && (annot.status ?? "none") !== filterStatus) return false;
    if (!authorNeedle) return true;
    return authorSearchKey(resolveFilterAuthorDisplay(annot.author, options)).includes(
      authorNeedle,
    );
  });
}

export function groupAnnotationReplies(
  annotations: readonly Annotation[],
): Map<string, Annotation[]> {
  const roots = threadRoots(annotations);
  const map = new Map<string, Annotation[]>();
  for (const annot of annotations) {
    const root = roots.get(annot.id);
    if (!root || root === annot.id) continue;
    const list = map.get(root) ?? [];
    list.push(annot);
    map.set(root, list);
  }
  return map;
}

export interface AnnotationReviewFilter {
  filterType: string;
  filterStatus: string;
  filterAuthor: string;
}

export interface XfdfExportScopeSummary {
  filtersActive: boolean;
  exportMode: "all" | "selected";
  visibleCount: number;
  visibleReplyCount: number;
  exportCount: number;
  exportReplyCount: number;
  /** Structural scope fingerprint containing only mode, filter enums, counts, and sorted IDs (no author/body text). */
  scopeKey: string;
}

export function hasActiveReviewFilters(filter: AnnotationReviewFilter): boolean {
  return (
    filter.filterType !== "all" ||
    filter.filterStatus !== "all" ||
    filter.filterAuthor.trim().length > 0
  );
}

/** Summarizes visible filtered scope vs actual XFDF export plan without copying author/body text (#1173). */
export function buildXfdfExportScope(
  annotations: readonly Annotation[],
  filter: AnnotationReviewFilter,
  selectedIds?: ReadonlySet<string>,
  filterOptions?: FilterAnnotationsOptions,
): XfdfExportScopeSummary {
  const filtersActive = hasActiveReviewFilters(filter);
  const visibleCards = filterAnnotationsList(
    annotations,
    filter.filterType,
    filter.filterStatus,
    filter.filterAuthor,
    filterOptions,
  );
  const visibleIds = new Set(visibleCards.map((a) => a.id));
  const roots = threadRoots(annotations);
  let visibleCount = 0;
  let visibleReplyCount = 0;
  for (const annot of annotations) {
    const root = roots.get(annot.id);
    if (root === undefined || !visibleIds.has(root)) continue;
    // A detached reply can head a visible card, but remains a reply in XFDF.
    if (annot.inReplyTo) visibleReplyCount += 1;
    else visibleCount += 1;
  }

  const exportMode = selectedIds ? "selected" : "all";
  const exportPlan = selectedIds ? annotations.filter((a) => selectedIds.has(a.id)) : annotations;
  let exportCount = 0;
  let exportReplyCount = 0;
  const exportIds: string[] = [];
  for (const annot of exportPlan) {
    exportIds.push(annot.id);
    if (annot.inReplyTo) exportReplyCount += 1;
    else exportCount += 1;
  }
  exportIds.sort();
  const sortedVisibleIds = [...visibleIds].sort();
  const scopeKey = JSON.stringify({
    exportMode,
    exportIds,
    exportCount,
    exportReplyCount,
    visibleIds: sortedVisibleIds,
    visibleCount,
    visibleReplyCount,
    filterType: filter.filterType,
    filterStatus: filter.filterStatus,
    hasAuthorFilter: filter.filterAuthor.trim().length > 0,
  });

  return {
    filtersActive,
    exportMode,
    visibleCount,
    visibleReplyCount,
    exportCount,
    exportReplyCount,
    scopeKey,
  };
}

export function formatXfdfExportScopeMessage(
  messages: Pick<
    VellumUiMessages,
    "xfdfFilterExportConfirmMessage" | "xfdfExportScopeAll" | "xfdfExportScopeSelected"
  >,
  scope: XfdfExportScopeSummary,
): string {
  const scopeLabel =
    scope.exportMode === "selected"
      ? messages.xfdfExportScopeSelected
      : messages.xfdfExportScopeAll;
  return messages.xfdfFilterExportConfirmMessage
    .replace("{scope}", scopeLabel)
    .replace("{visibleCount}", String(scope.visibleCount))
    .replace("{visibleReplies}", String(scope.visibleReplyCount))
    .replace("{exportCount}", String(scope.exportCount))
    .replace("{exportReplies}", String(scope.exportReplyCount));
}

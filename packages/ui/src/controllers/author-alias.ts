import type { Annotation, VellumUiMessages } from "@vellum-sdk/core";
import type { AnnotationController } from "./annotation-controller.js";

/** Tracks stable per-document author ordinal numbers so filters never renumber aliases (#1627). */
export class AuthorAliasTracker {
  private readonly ordinals = new Map<string, number>();
  private lastDoc: unknown = null;

  syncDocument(doc: unknown): void {
    const nextDoc = doc ?? null;
    if (nextDoc !== this.lastDoc) {
      this.ordinals.clear();
      this.lastDoc = nextDoc;
    }
  }

  assign(annotations: readonly Pick<Annotation, "author">[]): void {
    for (const annot of annotations) {
      const key = (annot.author ?? "").trim();
      if (!key || this.ordinals.has(key)) continue;
      this.ordinals.set(key, this.ordinals.size + 1);
    }
  }

  toMap(prefix = "Reviewer"): Map<string, string> {
    const map = new Map<string, string>();
    for (const [author, index] of this.ordinals) {
      map.set(author, `${prefix} ${index}`);
    }
    return map;
  }

  reset(): void {
    this.ordinals.clear();
    this.lastDoc = null;
  }

  sync(
    annotations: Pick<AnnotationController, "annotations" | "filterAuthor">,
    doc: unknown,
    maskAuthors: boolean,
    changed: Map<string, unknown>,
  ): void {
    syncAuthorAliasState(this, annotations, doc, maskAuthors, changed);
  }

  shellProps(
    host: EventTarget & { maskAuthors: boolean; requestUpdate(): void },
    annotations: Pick<AnnotationController, "annotations" | "filterAuthor">,
    messages: Pick<VellumUiMessages, "aliasReviewer">,
    doc: unknown,
  ) {
    return buildViewerAliasShellProps(host, this, annotations, messages, doc);
  }
}

export interface ViewerAliasHost extends EventTarget {
  maskAuthors: boolean;
  viewerState?: { document?: unknown };
  requestUpdate(): void;
}

/** Syncs document-scoped alias assignments and clears author search on mode toggle (#1627). */
export function syncAuthorAliasState(
  tracker: AuthorAliasTracker,
  annotations: Pick<AnnotationController, "annotations" | "filterAuthor">,
  doc: unknown,
  maskAuthors: boolean,
  changed: Map<string, unknown>,
): void {
  tracker.syncDocument(doc);
  if (changed.has("maskAuthors") && Boolean(changed.get("maskAuthors")) !== maskAuthors) {
    annotations.filterAuthor = "";
  }
  tracker.assign(annotations.annotations);
}

/** Builds viewer shell alias props without mutating source annotations (#935, #1627). */
export function buildViewerAliasShellProps(
  host: EventTarget & { maskAuthors: boolean; requestUpdate(): void },
  tracker: AuthorAliasTracker,
  annotations: Pick<AnnotationController, "annotations" | "filterAuthor">,
  messages: Pick<VellumUiMessages, "aliasReviewer">,
  doc: unknown,
) {
  tracker.syncDocument(doc);
  tracker.assign(annotations.annotations);
  const prefix = messages.aliasReviewer || "Reviewer";
  return {
    maskAuthors: Boolean(host.maskAuthors),
    authorAliases: tracker.toMap(prefix),
    onMaskAuthorsChange: (next: boolean) => {
      if (Boolean(host.maskAuthors) === next) return;
      host.maskAuthors = next;
      annotations.filterAuthor = "";
      host.dispatchEvent(
        new CustomEvent("mask-authors-change", {
          detail: { maskAuthors: next },
          bubbles: true,
          composed: true,
        }),
      );
      host.requestUpdate();
    },
  };
}

/** Creates a cohesive alias state controller bound to a viewer element (#1627). */
export function createViewerAliasBinding(
  host: ViewerAliasHost,
  annotations: Pick<AnnotationController, "annotations" | "filterAuthor">,
) {
  const tracker = new AuthorAliasTracker();
  return {
    reset: () => tracker.reset(),
    sync: (changed: Map<string, unknown>) =>
      syncAuthorAliasState(
        tracker,
        annotations,
        host.viewerState?.document,
        host.maskAuthors,
        changed,
      ),
    props: (messages: Pick<VellumUiMessages, "aliasReviewer">) =>
      buildViewerAliasShellProps(host, tracker, annotations, messages, host.viewerState?.document),
  };
}

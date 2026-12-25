import {
  type Annotation,
  type AnnotationColor,
  type AnnotationHistoryState,
  type AnnotationPermissionConfig,
  type AnnotationPoint,
  type AnnotationStatus,
  canCreateAnnotation,
  canEditAnnotation,
  type RedactionResult,
  type Rotation,
  type VellumEngine,
} from "@vellum/core";
import { filterAnnotationsList, groupAnnotationReplies } from "./annotation-filter.js";
import {
  boundingRectFromPoints,
  clamp01,
  MIN_RECT_SIZE,
  normalizeMarkupRect,
  rectFromPoints,
  toDisplayPoint,
  toDisplayRect,
  toUnrotatedPoint,
} from "./annotation-geometry.js";
import {
  createStampAnnotation,
  createWatermarkAnnotation,
  type StampPreset,
} from "./annotation-presets.js";
import { scaleInkStrokeWidth } from "./touch-gesture-controller.js";

export { rectFromPoints, toDisplayPoint, toDisplayRect, toUnrotatedPoint };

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
  pageIndex: number;
  tool: Exclude<AnnotationTool, "select" | "note" | "freeText" | "stamp" | "signature">;
  start: AnnotationPoint;
  current: AnnotationPoint;
  points: AnnotationPoint[];
  pressures?: number[];
}

const DEFAULT_COLORS: Record<Exclude<AnnotationTool, "select">, AnnotationColor> = {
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

function createAnnotationId(prefix: string): string {
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return `${prefix}-${random}`;
}

export class AnnotationController {
  tool: AnnotationTool = "select";
  annotations: Annotation[] = [];
  selectedId: string | null = null;
  history: AnnotationHistoryState = { canUndo: false, canRedo: false };
  noteText = "";
  stampPreset: StampPreset = "APPROVED";
  pendingSignatureDataUrl: string | null = null;
  draft: DraftAnnotation | null = null;
  filterType = "all";
  filterStatus = "all";
  filterAuthor = "";
  permissions: AnnotationPermissionConfig = {};
  private syncEpoch = 0;

  setTool(tool: AnnotationTool): void {
    this.tool = tool;
    this.draft = null;
    if (tool !== "select") this.selectedId = null;
  }
  setSignatureDataUrl(dataUrl: string | null): void {
    this.pendingSignatureDataUrl = dataUrl;
    if (dataUrl) this.setTool("signature");
  }
  selectAnnotation(id: string | null): void {
    this.selectedId = id;
  }
  getForPage(pageIndex: number): Annotation[] {
    return this.annotations.filter((annot) => annot.pageIndex === pageIndex);
  }
  startDraft(
    pageIndex: number,
    displayPoint: AnnotationPoint,
    rotation: Rotation,
    fallbackText: string,
    pressure?: number,
  ): Annotation | null {
    if (this.tool === "select") return null;
    const point = toUnrotatedPoint(displayPoint, rotation);
    const now = new Date().toISOString();

    if (this.tool === "note") {
      const s = 0.032;
      return {
        id: createAnnotationId("note"),
        pageIndex,
        rect: { x: clamp01(point.x - s / 2), y: clamp01(point.y - s / 2), width: s, height: s },
        color: DEFAULT_COLORS.note,
        author: null,
        createdAt: now,
        kind: { type: "note", contents: this.noteText.trim() || fallbackText },
      };
    }
    if (this.tool === "freeText") {
      const [width, height] = [0.24, 0.045];
      return {
        id: createAnnotationId("ft"),
        pageIndex,
        rect: {
          x: clamp01(Math.min(1 - width, point.x)),
          y: clamp01(Math.min(1 - height, point.y)),
          width,
          height,
        },
        color: DEFAULT_COLORS.freeText,
        author: null,
        createdAt: now,
        kind: { type: "freeText", text: this.noteText.trim() || fallbackText, fontSize: 14 },
      };
    }
    if (this.tool === "stamp") {
      return createStampAnnotation(createAnnotationId("stamp"), pageIndex, point, this.stampPreset);
    }
    if (this.tool === "signature") {
      if (!this.pendingSignatureDataUrl) return null;
      const [width, height] = [0.22, 0.08];
      return {
        id: createAnnotationId("sig"),
        pageIndex,
        rect: {
          x: clamp01(Math.min(1 - width, point.x - width / 2)),
          y: clamp01(Math.min(1 - height, point.y - height / 2)),
          width,
          height,
        },
        color: DEFAULT_COLORS.signature,
        author: null,
        createdAt: now,
        kind: { type: "signature", imageDataUrl: this.pendingSignatureDataUrl },
      };
    }

    this.draft = {
      pageIndex,
      tool: this.tool,
      start: point,
      current: point,
      points: [point],
      ...(pressure !== undefined ? { pressures: [pressure] } : {}),
    };
    return null;
  }

  moveDraft(displayPoint: AnnotationPoint, rotation: Rotation, pressure?: number): boolean {
    if (!this.draft) return false;
    const point = toUnrotatedPoint(displayPoint, rotation);
    this.draft.current = point;
    if (this.draft.tool === "ink") {
      this.draft.points.push(point);
      if (pressure !== undefined) {
        this.draft.pressures = this.draft.pressures ?? [];
        this.draft.pressures.push(pressure);
      }
    }
    return true;
  }

  finishDraft(): Annotation | null {
    const active = this.draft;
    this.draft = null;
    if (!active) return null;
    const now = new Date().toISOString();

    if (active.tool === "ink") {
      if (active.points.length < 2) return null;
      return {
        id: createAnnotationId("ink"),
        pageIndex: active.pageIndex,
        rect: boundingRectFromPoints(active.points),
        color: DEFAULT_COLORS.ink,
        author: null,
        createdAt: now,
        kind: {
          type: "ink",
          strokes: [active.points],
          strokeWidth: scaleInkStrokeWidth(0.004, active.pressures ?? []),
        },
      };
    }

    const rect = rectFromPoints(active.start, active.current);
    if (active.tool === "highlight" || active.tool === "underline" || active.tool === "strikeOut") {
      const normalized = normalizeMarkupRect(rect);
      if (!normalized) return null;
      return {
        id: createAnnotationId(active.tool),
        pageIndex: active.pageIndex,
        rect: normalized,
        color: DEFAULT_COLORS[active.tool],
        author: null,
        createdAt: now,
        kind: { type: active.tool, quads: [normalized] },
      };
    }
    if (rect.width < MIN_RECT_SIZE || rect.height < MIN_RECT_SIZE) return null;

    if (active.tool === "redact") {
      return {
        id: createAnnotationId("redact"),
        pageIndex: active.pageIndex,
        rect,
        color: DEFAULT_COLORS.redact,
        author: null,
        createdAt: now,
        kind: { type: "redact", overlayText: null, applied: false },
      };
    }

    return {
      id: createAnnotationId("rect"),
      pageIndex: active.pageIndex,
      rect,
      color: DEFAULT_COLORS.rectangle,
      author: null,
      createdAt: now,
      kind: { type: "rectangle", strokeWidth: 0.004, fill: null },
    };
  }

  getPendingRedactions(): Annotation[] {
    return this.annotations.filter((a) => a.kind.type === "redact" && !a.kind.applied);
  }
  async applyPendingRedactions(engine: VellumEngine): Promise<RedactionResult> {
    // Always sync from the engine first so page moves/deletions cannot target stale pages (#604).
    await this.syncFromEngine(engine);
    const startEpoch = this.syncEpoch;
    const startDoc = engine.getState?.().document;
    const isCurrent = () =>
      this.syncEpoch === startEpoch &&
      (!engine.getState || (engine.getState().loaded && engine.getState().document === startDoc));
    const pending = this.getPendingRedactions();
    if (pending.length === 0) return { pagesModified: 0, removedObjects: 0, appliedRegions: 0 };
    const result = await engine.applyRedactions(
      pending.map((annot) => ({ pageIndex: annot.pageIndex, rect: annot.rect })),
    );
    if (!isCurrent()) return result;
    for (const annot of pending) {
      if (!isCurrent()) return result;
      await engine.removeAnnotation(annot.id);
    }
    if (isCurrent()) await this.syncFromEngine(engine);
    return result;
  }
  async syncFromEngine(engine: VellumEngine): Promise<void> {
    const reqEpoch = ++this.syncEpoch;
    const startDoc = engine.getState?.().document;
    const [annotations, history] = await Promise.all([
      engine.listAnnotations(),
      engine.getHistoryState(),
    ]);
    if (reqEpoch !== this.syncEpoch || (engine.getState && engine.getState().document !== startDoc))
      return;
    this.annotations = annotations;
    this.history = history;
    if (this.selectedId && !annotations.some((a) => a.id === this.selectedId))
      this.selectedId = null;
  }
  async addAnnotation(engine: VellumEngine, annotation: Annotation): Promise<string> {
    if (!canCreateAnnotation(this.permissions)) return "";
    const withAuthor =
      (annotation.author ?? this.permissions.currentUser)
        ? { ...annotation, author: annotation.author ?? this.permissions.currentUser ?? null }
        : annotation;
    const id = await engine.addAnnotation(withAuthor);
    await this.syncFromEngine(engine);
    return id;
  }
  async removeSelected(engine: VellumEngine): Promise<boolean> {
    if (!this.selectedId) return false;
    const target = this.annotations.find((a) => a.id === this.selectedId);
    if (!target || !canEditAnnotation(target, this.permissions)) return false;
    const changed = await engine.removeAnnotation(this.selectedId);
    if (changed) {
      this.selectedId = null;
      await this.syncFromEngine(engine);
    }
    return changed;
  }
  async undo(engine: VellumEngine): Promise<boolean> {
    const changed = await engine.undo();
    if (changed) await this.syncFromEngine(engine);
    return changed;
  }
  async redo(engine: VellumEngine): Promise<boolean> {
    const changed = await engine.redo();
    if (changed) await this.syncFromEngine(engine);
    return changed;
  }

  async exportXfdf(engine: VellumEngine): Promise<string> {
    return engine.exportXfdf();
  }
  async importXfdf(engine: VellumEngine, xfdf: string): Promise<number> {
    const count = await engine.importXfdf(xfdf);
    await this.syncFromEngine(engine);
    return count;
  }
  getFilteredAnnotations(): Annotation[] {
    return filterAnnotationsList(
      this.annotations,
      this.filterType,
      this.filterStatus,
      this.filterAuthor,
    );
  }
  getRepliesMap(): Map<string, Annotation[]> {
    return groupAnnotationReplies(this.annotations);
  }
  async replyToAnnotation(
    engine: VellumEngine,
    parentId: string,
    contents: string,
    author: string | null = null,
  ): Promise<string | null> {
    const parent = this.annotations.find((a) => a.id === parentId);
    const trimmed = contents.trim();
    if (!parent || !trimmed) return null;
    const reply: Annotation = {
      id: createAnnotationId("reply"),
      pageIndex: parent.pageIndex,
      rect: parent.rect,
      color: DEFAULT_COLORS.note,
      author,
      createdAt: new Date().toISOString(),
      inReplyTo: parent.id,
      status: null,
      kind: { type: "note", contents: trimmed },
    };
    return this.addAnnotation(engine, reply);
  }
  async addWatermark(engine: VellumEngine, pageIndex: number, text: string): Promise<string> {
    return this.addAnnotation(
      engine,
      createWatermarkAnnotation(createAnnotationId("wm"), pageIndex, text),
    );
  }
  async setAnnotationStatus(
    engine: VellumEngine,
    id: string,
    status: AnnotationStatus,
  ): Promise<boolean> {
    const target = this.annotations.find((a) => a.id === id);
    if (!target || !canEditAnnotation(target, this.permissions)) return false;
    const updated: Annotation = { ...target, status };
    const changed = await engine.updateAnnotation(updated);
    if (changed) await this.syncFromEngine(engine);
    return changed;
  }
  reset(): void {
    this.syncEpoch += 1;
    this.tool = "select";
    this.annotations = [];
    this.selectedId = null;
    this.history = { canUndo: false, canRedo: false };
    this.noteText = "";
    this.pendingSignatureDataUrl = null;
    this.draft = null;
    this.filterType = "all";
    this.filterStatus = "all";
    this.filterAuthor = "";
  }
}

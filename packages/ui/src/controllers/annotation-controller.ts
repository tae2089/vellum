import type {
  Annotation,
  AnnotationColor,
  AnnotationHistoryState,
  AnnotationPoint,
  AnnotationRect,
  RedactionResult,
  Rotation,
  VellumEngine,
} from "@vellum/core";

export type AnnotationTool =
  "select" | "highlight" | "rectangle" | "ink" | "note" | "signature" | "redact";

export interface DraftAnnotation {
  pageIndex: number;
  tool: Exclude<AnnotationTool, "select" | "note" | "signature">;
  start: AnnotationPoint;
  current: AnnotationPoint;
  points: AnnotationPoint[];
}

const DEFAULT_COLORS: Record<Exclude<AnnotationTool, "select">, AnnotationColor> = {
  highlight: { r: 250, g: 204, b: 21, a: 110 },
  rectangle: { r: 37, g: 99, b: 235, a: 255 },
  ink: { r: 220, g: 38, b: 38, a: 255 },
  note: { r: 245, g: 158, b: 11, a: 255 },
  signature: { r: 17, g: 24, b: 39, a: 255 },
  redact: { r: 220, g: 38, b: 38, a: 255 },
};

const MIN_RECT_SIZE = 0.005;

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export function toUnrotatedPoint(point: AnnotationPoint, rotation: Rotation): AnnotationPoint {
  const x = clamp01(point.x);
  const y = clamp01(point.y);
  switch (rotation) {
    case 90:
      return { x: y, y: 1 - x };
    case 180:
      return { x: 1 - x, y: 1 - y };
    case 270:
      return { x: 1 - y, y: x };
    default:
      return { x, y };
  }
}

export function toDisplayPoint(point: AnnotationPoint, rotation: Rotation): AnnotationPoint {
  switch (rotation) {
    case 90:
      return { x: 1 - point.y, y: point.x };
    case 180:
      return { x: 1 - point.x, y: 1 - point.y };
    case 270:
      return { x: point.y, y: 1 - point.x };
    default:
      return { ...point };
  }
}

export function toDisplayRect(rect: AnnotationRect, rotation: Rotation): AnnotationRect {
  switch (rotation) {
    case 90:
      return {
        x: 1 - rect.y - rect.height,
        y: rect.x,
        width: rect.height,
        height: rect.width,
      };
    case 180:
      return {
        x: 1 - rect.x - rect.width,
        y: 1 - rect.y - rect.height,
        width: rect.width,
        height: rect.height,
      };
    case 270:
      return {
        x: rect.y,
        y: 1 - rect.x - rect.width,
        width: rect.height,
        height: rect.width,
      };
    default:
      return { ...rect };
  }
}

export function rectFromPoints(a: AnnotationPoint, b: AnnotationPoint): AnnotationRect {
  const minX = clamp01(Math.min(a.x, b.x));
  const minY = clamp01(Math.min(a.y, b.y));
  const maxX = clamp01(Math.max(a.x, b.x));
  const maxY = clamp01(Math.max(a.y, b.y));
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function boundingRectFromPoints(points: AnnotationPoint[]): AnnotationRect {
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const pt of points) {
    minX = Math.min(minX, clamp01(pt.x));
    minY = Math.min(minY, clamp01(pt.y));
    maxX = Math.max(maxX, clamp01(pt.x));
    maxY = Math.max(maxY, clamp01(pt.y));
  }
  return {
    x: minX,
    y: minY,
    width: Math.max(MIN_RECT_SIZE, maxX - minX),
    height: Math.max(MIN_RECT_SIZE, maxY - minY),
  };
}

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
  pendingSignatureDataUrl: string | null = null;
  draft: DraftAnnotation | null = null;

  setTool(tool: AnnotationTool): void {
    this.tool = tool;
    this.draft = null;
    if (tool !== "select") {
      this.selectedId = null;
    }
  }

  setSignatureDataUrl(dataUrl: string | null): void {
    this.pendingSignatureDataUrl = dataUrl;
    if (dataUrl) {
      this.setTool("signature");
    }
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
    fallbackNote: string,
  ): Annotation | null {
    if (this.tool === "select") {
      return null;
    }
    const point = toUnrotatedPoint(displayPoint, rotation);
    if (this.tool === "note") {
      const contents = this.noteText.trim() || fallbackNote;
      const size = 0.032;
      return {
        id: createAnnotationId("note"),
        pageIndex,
        rect: {
          x: clamp01(point.x - size / 2),
          y: clamp01(point.y - size / 2),
          width: size,
          height: size,
        },
        color: DEFAULT_COLORS.note,
        author: null,
        createdAt: new Date().toISOString(),
        kind: { type: "note", contents },
      };
    }

    if (this.tool === "signature") {
      if (!this.pendingSignatureDataUrl) {
        return null;
      }
      const width = 0.22;
      const height = 0.08;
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
        createdAt: new Date().toISOString(),
        kind: { type: "signature", imageDataUrl: this.pendingSignatureDataUrl },
      };
    }

    this.draft = {
      pageIndex,
      tool: this.tool,
      start: point,
      current: point,
      points: [point],
    };
    return null;
  }

  moveDraft(displayPoint: AnnotationPoint, rotation: Rotation): boolean {
    if (!this.draft) {
      return false;
    }
    const point = toUnrotatedPoint(displayPoint, rotation);
    this.draft.current = point;
    if (this.draft.tool === "ink") {
      this.draft.points.push(point);
    }
    return true;
  }

  finishDraft(): Annotation | null {
    const active = this.draft;
    this.draft = null;
    if (!active) {
      return null;
    }

    if (active.tool === "ink") {
      if (active.points.length < 2) {
        return null;
      }
      return {
        id: createAnnotationId("ink"),
        pageIndex: active.pageIndex,
        rect: boundingRectFromPoints(active.points),
        color: DEFAULT_COLORS.ink,
        author: null,
        createdAt: new Date().toISOString(),
        kind: { type: "ink", strokes: [active.points], strokeWidth: 0.004 },
      };
    }

    const rect = rectFromPoints(active.start, active.current);
    if (rect.width < MIN_RECT_SIZE || rect.height < MIN_RECT_SIZE) {
      return null;
    }

    if (active.tool === "highlight") {
      return {
        id: createAnnotationId("hl"),
        pageIndex: active.pageIndex,
        rect,
        color: DEFAULT_COLORS.highlight,
        author: null,
        createdAt: new Date().toISOString(),
        kind: { type: "highlight", quads: [rect] },
      };
    }

    if (active.tool === "redact") {
      return {
        id: createAnnotationId("redact"),
        pageIndex: active.pageIndex,
        rect,
        color: DEFAULT_COLORS.redact,
        author: null,
        createdAt: new Date().toISOString(),
        kind: { type: "redact", overlayText: null, applied: false },
      };
    }

    return {
      id: createAnnotationId("rect"),
      pageIndex: active.pageIndex,
      rect,
      color: DEFAULT_COLORS.rectangle,
      author: null,
      createdAt: new Date().toISOString(),
      kind: { type: "rectangle", strokeWidth: 0.004, fill: null },
    };
  }

  getPendingRedactions(): Annotation[] {
    return this.annotations.filter((a) => a.kind.type === "redact" && !a.kind.applied);
  }

  async applyPendingRedactions(engine: VellumEngine): Promise<RedactionResult> {
    const pending = this.getPendingRedactions();
    if (pending.length === 0) {
      return { pagesModified: 0, removedObjects: 0, appliedRegions: 0 };
    }
    const result = await engine.applyRedactions(
      pending.map((annot) => ({ pageIndex: annot.pageIndex, rect: annot.rect })),
    );
    for (const annot of pending) {
      await engine.removeAnnotation(annot.id);
    }
    await this.syncFromEngine(engine);
    return result;
  }

  async syncFromEngine(engine: VellumEngine): Promise<void> {
    const [annotations, history] = await Promise.all([
      engine.listAnnotations(),
      engine.getHistoryState(),
    ]);
    this.annotations = annotations;
    this.history = history;
    if (this.selectedId && !annotations.some((a) => a.id === this.selectedId)) {
      this.selectedId = null;
    }
  }

  async addAnnotation(engine: VellumEngine, annotation: Annotation): Promise<string> {
    const id = await engine.addAnnotation(annotation);
    await this.syncFromEngine(engine);
    return id;
  }

  async removeSelected(engine: VellumEngine): Promise<boolean> {
    if (!this.selectedId) {
      return false;
    }
    const changed = await engine.removeAnnotation(this.selectedId);
    if (changed) {
      this.selectedId = null;
      await this.syncFromEngine(engine);
    }
    return changed;
  }

  async undo(engine: VellumEngine): Promise<boolean> {
    const changed = await engine.undo();
    if (changed) {
      await this.syncFromEngine(engine);
    }
    return changed;
  }

  async redo(engine: VellumEngine): Promise<boolean> {
    const changed = await engine.redo();
    if (changed) {
      await this.syncFromEngine(engine);
    }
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

  reset(): void {
    this.tool = "select";
    this.annotations = [];
    this.selectedId = null;
    this.history = { canUndo: false, canRedo: false };
    this.noteText = "";
    this.pendingSignatureDataUrl = null;
    this.draft = null;
  }
}

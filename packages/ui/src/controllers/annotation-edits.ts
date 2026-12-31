import {
  type Annotation,
  type AnnotationColor,
  type AnnotationPoint,
  canEditAnnotation,
  layoutFreeText,
  type PageInfo,
  type Rotation,
  type VellumEngine,
} from "@vellum-sdk/core";
import type { AnnotationController } from "./annotation-controller.js";
import {
  isResizableAnnotation,
  isRotatableAnnotation,
  type ResizeAnchor,
  resizeAnnotation,
  rotateAnnotation,
} from "./annotation-resize.js";
import { translateAnnotation } from "./annotation-translation.js";

interface EditHost {
  annotations: AnnotationController;
  engine: VellumEngine;
  emitMutation: (result: Promise<unknown>) => void;
}

export function annotationText(mark: Annotation) {
  const kind = mark.kind;
  if (kind.type === "note") return kind.contents;
  if (kind.type === "freeText") return kind.text;
}

function withText(mark: Annotation, text: string, page?: PageInfo) {
  if (!text.trim() || text === annotationText(mark)) return mark;
  const kind = mark.kind;
  if (kind.type === "note") return { ...mark, kind: { ...kind, contents: text } };
  if (kind.type === "freeText" && page && page.height > 0) {
    const { rect } = mark;
    const layout = layoutFreeText(text, rect.width * page.width, kind.fontSize);
    const needed =
      Math.ceil(layout.lineHeight * layout.lines.length + 2 * layout.insetY) / page.height;
    if (needed > 1) return mark;
    const height = Math.max(rect.height, needed);
    return {
      ...mark,
      rect: { ...rect, height, y: Math.min(rect.y, 1 - height) },
      kind: { ...kind, text },
    };
  }
  return mark;
}

function withWatermark(
  mark: Annotation,
  text: string,
  opacity: number,
  rotationDeg?: number,
  color?: AnnotationColor,
): Annotation {
  const { kind } = mark;
  const next = text.trim();
  if (kind.type !== "watermark" || !next) return mark;
  const nextRotation =
    rotationDeg !== undefined && Number.isFinite(rotationDeg)
      ? Math.max(-180, Math.min(180, Math.round(rotationDeg)))
      : kind.rotationDeg;
  const nextColor = color ?? mark.color;
  const sameColor =
    nextColor.r === mark.color.r &&
    nextColor.g === mark.color.g &&
    nextColor.b === mark.color.b &&
    nextColor.a === mark.color.a;
  if (
    next === kind.text &&
    opacity === kind.opacity &&
    nextRotation === kind.rotationDeg &&
    sameColor
  )
    return mark;
  return {
    ...mark,
    color: nextColor,
    kind: { ...kind, text: next, opacity, rotationDeg: nextRotation },
  };
}

const pending = new WeakMap<AnnotationController, Promise<boolean>>();

// Coordinate movement, text, review status and history commands across Lit renders.
export function queueAnnotationChange(
  controller: AnnotationController,
  engine: VellumEngine,
  change: () => Promise<boolean> | false,
) {
  const doc = engine.getState?.().document;
  const run = async () => {
    if (engine.getState?.().document !== doc || engine.getState?.().loading) return false;
    const changed = await change();
    if (changed && engine.getState?.().document === doc) await controller.syncFromEngine(engine);
    return changed;
  };
  const preceding = pending.get(controller);
  const result = preceding ? preceding.then(run, () => false) : run();
  pending.set(controller, result);
  const clear = () => {
    if (pending.get(controller) === result) pending.delete(controller);
  };
  void result.then(clear, clear);
  return result;
}

// One Worker update per gesture. Serialize consecutive key presses against
// the latest acknowledged position instead of replaying stale rectangles.
export function annotationEdits({ annotations, engine, emitMutation }: EditHost) {
  const document = engine?.getState?.().document;
  const selected = () => annotations.annotations.find((a) => a.id === annotations.selectedId);
  const editable = (mark: Annotation) => {
    const state = engine?.getState?.();
    return (
      document?.mimeType === "application/pdf" &&
      state?.document === document &&
      !state.loading &&
      annotations.tool === "select" &&
      !mark.inReplyTo &&
      canEditAnnotation(mark, annotations.permissions)
    );
  };
  const movable = (mark: Annotation) =>
    editable(mark) &&
    mark.kind.type !== "watermark" &&
    !(mark.kind.type === "redact" && mark.kind.applied);
  function submit(original: Annotation, change: (latest: Annotation) => Annotation) {
    const result = queueAnnotationChange(annotations, engine, () => {
      const current = selected();
      if (
        !current ||
        current.id !== original.id ||
        current.pageIndex !== original.pageIndex ||
        current.kind.type !== original.kind.type ||
        !editable(current)
      )
        return false;
      const next = change(current);
      if (next === current) return false;
      return engine.updateAnnotation(next);
    });
    emitMutation(result);
    return result;
  }
  return {
    selected,
    document,
    editable,
    movable,
    setText(mark: Annotation, text: string) {
      return submit(mark, (current) =>
        annotationText(mark) === annotationText(current)
          ? withText(current, text, document?.pages[current.pageIndex])
          : current,
      );
    },
    setWatermark(
      mark: Annotation,
      text: string,
      opacity: number,
      rotationDeg?: number,
      color?: AnnotationColor,
    ) {
      return submit(mark, (current) => withWatermark(current, text, opacity, rotationDeg, color));
    },
    move(mark: Annotation, delta: AnnotationPoint, rotation: Rotation) {
      return submit(mark, (current) =>
        movable(current) && engine.getState().rotation === rotation
          ? translateAnnotation(current, delta, rotation)
          : current,
      );
    },
    resize(
      mark: Annotation,
      delta: AnnotationPoint,
      rotation: Rotation,
      keepAspect: boolean,
      anchor?: ResizeAnchor,
    ) {
      return submit(mark, (current) =>
        movable(current) &&
        isResizableAnnotation(current) &&
        engine.getState().rotation === rotation
          ? resizeAnnotation(current, delta, rotation, keepAspect, anchor)
          : current,
      );
    },
    rotate(mark: Annotation, rotationDeg: number, deltaDeg = 0, pageWidth = 1, pageHeight = 1) {
      return submit(mark, (current) =>
        movable(current) && isRotatableAnnotation(current)
          ? rotateAnnotation(current, rotationDeg, deltaDeg, pageWidth, pageHeight)
          : current,
      );
    },
  };
}
export type AnnotationEdits = ReturnType<typeof annotationEdits>;

import type { Annotation, Rotation } from "@vellum-sdk/core";
import { html, noChange, nothing } from "lit";
import { AsyncDirective } from "lit/async-directive.js";
import { directive, type ElementPart } from "lit/directive.js";
import { toDisplayRect } from "../controllers/annotation-geometry.js";
import {
  isResizableAnnotation,
  isRotatableAnnotation,
  normalizeStampAngle,
  projectStampResizeDelta,
  resizeAnnotation,
  resolveResizeHandle,
} from "../controllers/annotation-resize.js";
import { computeAnnotationSnap, type SnapGuide } from "../controllers/annotation-snap.js";
import { translateAnnotation } from "../controllers/annotation-translation.js";
import { elementStyle, rectStyle } from "../styles/element-style.js";
import { openAnnotationEditor } from "./annotation-editor.js";
import type { AnnotationLayerProps } from "./annotation-layer.js";

function owner(event: Event) {
  const target = (event.target as Element).closest<HTMLElement>(
    "[data-annot-id],[data-move-id],[data-resize-id],[data-rotate-id]",
  );
  return (
    target?.dataset.rotateId ??
    target?.dataset.resizeId ??
    target?.dataset.annotId ??
    target?.dataset.moveId
  );
}

function dragMode(event: Event): "move" | "resize" | "rotate" {
  const target = event.target as Element;
  if (target.closest("[data-rotate-id]")) return "rotate";
  if (target.closest("[data-resize-id]")) return "resize";
  return "move";
}

export function editByClick(event: MouseEvent, props: AnnotationLayerProps) {
  const mark = props.edits?.selected();
  if (mark && mark.id === owner(event) && props.edits?.editable(mark))
    openAnnotationEditor((event.currentTarget as Element).getRootNode() as ShadowRoot, mark.id);
}

const arrows = new Map([
  ["ArrowLeft", [-1, 0]],
  ["ArrowRight", [1, 0]],
  ["ArrowUp", [0, -1]],
  ["ArrowDown", [0, 1]],
]);

export function moveByKey(event: KeyboardEvent, props: AnnotationLayerProps) {
  const { edits, pageIndex, rotation } = props;
  if (active.has(event.currentTarget as HTMLElement)) return;
  const mark = edits?.selected();
  if (!edits || !mark || mark.pageIndex !== pageIndex || !edits.movable(mark)) return;
  if (
    event.defaultPrevented ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.isComposing ||
    event.keyCode === 229
  )
    return;
  const arrow = arrows.get(event.key);
  if (!arrow) return;
  const layer = event.currentTarget as HTMLElement;
  const { width, height } = layer.getBoundingClientRect();
  if (!width || !height) return;
  event.stopPropagation();
  event.preventDefault();
  const step = event.shiftKey ? 10 : 1;
  void edits.move(mark, { x: (arrow[0] * step) / width, y: (arrow[1] * step) / height }, rotation);
}

interface Drag {
  pointer: number;
  startX: number;
  startY: number;
  width: number;
  height: number;
  rotation: Rotation;
  mark: Annotation;
  mode: "move" | "resize" | "rotate";
  startAngle?: number;
  previewEl?: HTMLElement | null;
  origTransform?: string;
  origOrigin?: string;
}

const active = new WeakMap<HTMLElement, Drag>();

function clearSnapGuides(layer: HTMLElement) {
  for (const el of layer.querySelectorAll(".annotation-snap-guide")) el.remove();
}

function renderSnapGuides(layer: HTMLElement, guides: readonly SnapGuide[]) {
  clearSnapGuides(layer);
  for (const guide of guides) {
    const el = layer.ownerDocument.createElement("div");
    el.className = "annotation-snap-guide";
    el.dataset.snapGuide = guide.axis;
    if (guide.axis === "x") el.style.left = `${guide.pos * 100}%`;
    else el.style.top = `${guide.pos * 100}%`;
    layer.append(el);
  }
}

function clear(layer: HTMLElement) {
  const drag = active.get(layer);
  if (drag?.previewEl) {
    drag.previewEl.style.transform = drag.origTransform ?? "";
    drag.previewEl.style.transformOrigin = drag.origOrigin ?? "";
  }
  active.delete(layer);
  layer.querySelector(".annotation-ghost")?.remove();
  clearSnapGuides(layer);
}

function findAnnotEl(layer: HTMLElement, id: string): HTMLElement | null {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return layer.querySelector<HTMLElement>(`[data-annot-id="${CSS.escape(id)}"]`);
  }
  for (const el of layer.querySelectorAll<HTMLElement>("[data-annot-id]")) {
    if (el.dataset.annotId === id) return el;
  }
  return null;
}

function isCurrent(drag: Drag, props: AnnotationLayerProps) {
  const { mark, rotation } = drag;
  return (
    mark.pageIndex === props.pageIndex &&
    props.rotation === rotation &&
    props.edits?.selected() === mark &&
    props.edits.movable(mark)
  );
}

// A page element can be reused for a different page, or disconnected
// without ever seeing the last pointer event.
class MoveLifetime extends AsyncDirective {
  private layer?: HTMLElement;
  render(_isCurrent: (drag: Drag) => boolean) {
    return noChange;
  }
  override update(part: ElementPart, [current]: [(drag: Drag) => boolean]) {
    this.layer = part.element as HTMLElement;
    const drag = active.get(this.layer);
    if (drag && !current(drag)) clear(this.layer);
    return noChange;
  }
  protected override disconnected() {
    if (this.layer) clear(this.layer);
  }
}
const lifetime = directive(MoveLifetime);
export function movementLifetime(props: AnnotationLayerProps) {
  return lifetime((drag: Drag) => isCurrent(drag, props));
}

export function startMove(event: PointerEvent, props: AnnotationLayerProps) {
  const layer = event.currentTarget as HTMLElement;
  if (event.defaultPrevented || event.button !== 0 || active.has(layer)) return;
  const id = owner(event);
  const mark = id && props.annotations.find((a) => a.id === id);
  const mode = dragMode(event);
  if (!mark || !props.edits?.movable(mark)) return;
  if (mode === "resize" && !isResizableAnnotation(mark)) return;
  if (mode === "rotate" && !isRotatableAnnotation(mark)) return;
  const layerRect = layer.getBoundingClientRect();
  const { width, height } = layerRect;
  if (!width || !height) return;
  event.preventDefault();
  props.onSelectAnnotation(mark.id);
  layer.focus({ preventScroll: true });
  let startAngle: number | undefined;
  if (mode === "rotate") {
    const box = toDisplayRect(mark.rect, props.rotation);
    const cx = layerRect.left + (box.x + box.width / 2) * width;
    const cy = layerRect.top + (box.y + box.height / 2) * height;
    startAngle = (Math.atan2(event.clientY - cy, event.clientX - cx) * 180) / Math.PI - 90;
  }
  active.set(layer, {
    pointer: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    width,
    height,
    rotation: props.rotation,
    mark,
    mode,
    ...(startAngle !== undefined ? { startAngle } : {}),
  });
  if (event.isTrusted) (event.target as Element).setPointerCapture?.(event.pointerId);
}

function updateGhost(layer: HTMLElement, next: Annotation, rotation: Rotation) {
  const ghost =
    layer.querySelector<HTMLElement>(".annotation-ghost") ??
    layer.ownerDocument.createElement("div");
  ghost.className = "annotation-ghost";
  Object.assign(ghost.style, rectStyle(toDisplayRect(next.rect, rotation)));
  ghost.style.transform =
    next.kind.type === "stamp" ? `rotate(${rotation + (next.kind.rotationDeg ?? -6)}deg)` : "";
  if (!ghost.isConnected) layer.append(ghost);
}

function trackResize(
  layer: HTMLElement,
  event: PointerEvent,
  drag: Drag,
  props: AnnotationLayerProps,
  delta: { x: number; y: number },
  ending: boolean,
) {
  const { mark, rotation } = drag;
  const keepAspect =
    event.shiftKey ||
    mark.kind.type === "signature" ||
    (mark.kind.type === "stamp" && Boolean(mark.kind.imageDataUrl));
  const isStamp = mark.kind.type === "stamp";
  const nextDelta = isStamp
    ? projectStampResizeDelta(mark, delta, rotation, props.pageWidth, props.pageHeight)
    : delta;
  const anchor = isStamp
    ? ({ x: 1, y: 1 } as const)
    : resolveResizeHandle(mark, rotation, props.pageWidth, props.pageHeight).anchor;
  if (ending) {
    void props.edits?.resize(mark, nextDelta, rotation, keepAspect, anchor);
    return;
  }
  updateGhost(layer, resizeAnnotation(mark, nextDelta, rotation, keepAspect, anchor), rotation);
  clearSnapGuides(layer);
}

function trackRotate(
  layer: HTMLElement,
  event: PointerEvent,
  drag: Drag,
  props: AnnotationLayerProps,
  ending: boolean,
) {
  const { mark, rotation } = drag;
  if (!isRotatableAnnotation(mark)) return;
  const layerRect = layer.getBoundingClientRect();
  const box = toDisplayRect(mark.rect, rotation);
  const cx = layerRect.left + (box.x + box.width / 2) * drag.width;
  const cy = layerRect.top + (box.y + box.height / 2) * drag.height;
  const rawAngle = (Math.atan2(event.clientY - cy, event.clientX - cx) * 180) / Math.PI - 90;
  const isStamp = mark.kind.type === "stamp";
  const angle = isStamp
    ? normalizeStampAngle(rawAngle - rotation, event.shiftKey)
    : normalizeStampAngle(rawAngle - (drag.startAngle ?? rawAngle), event.shiftKey);
  if (ending) {
    void props.edits?.rotate(mark, angle, isStamp ? 0 : angle, props.pageWidth, props.pageHeight);
    return;
  }
  layer.querySelector(".annotation-ghost")?.remove();
  if (drag.previewEl === undefined) {
    const el = findAnnotEl(layer, mark.id);
    drag.previewEl = el;
    drag.origTransform = el?.style.transform ?? "";
    drag.origOrigin = el?.style.transformOrigin ?? "";
  }
  if (drag.previewEl) {
    if (isStamp) {
      drag.previewEl.style.transform = `translate(-50%, -50%) rotate(${rotation + angle}deg)`;
    } else {
      drag.previewEl.style.transformOrigin =
        mark.kind.type === "rectangle"
          ? "50% 50%"
          : `${(box.x + box.width / 2) * 100}% ${(box.y + box.height / 2) * 100}%`;
      drag.previewEl.style.transform = `rotate(${angle}deg)`;
    }
  }
  clearSnapGuides(layer);
}

export function trackMove(event: PointerEvent, props: AnnotationLayerProps) {
  const layer = event.currentTarget as HTMLElement;
  const drag = active.get(layer);
  if (!drag || drag.pointer !== event.pointerId) return;
  const { mark, width, height, rotation } = drag;
  const { edits } = props;
  const ending = event.type !== "pointermove";
  if (ending) clear(layer);
  if (ending && event.type !== "pointerup") return;
  if (!edits || !isCurrent(drag, props)) return clear(layer);
  if (drag.mode === "rotate") return trackRotate(layer, event, drag, props, ending);
  const x = event.clientX - drag.startX,
    y = event.clientY - drag.startY;
  if (Math.hypot(x, y) < 3) {
    layer.querySelector(".annotation-ghost")?.remove();
    clearSnapGuides(layer);
    return;
  }
  const delta = { x: x / width, y: y / height };
  if (drag.mode === "resize") return trackResize(layer, event, drag, props, delta, ending);
  const rawNext = translateAnnotation(mark, delta, rotation);
  const siblings = props.annotations
    .filter((a) => a.id !== mark.id && !a.inReplyTo)
    .map((a) => toDisplayRect(a.rect, rotation));
  const snap = event.altKey
    ? { dx: 0, dy: 0, guides: [] }
    : computeAnnotationSnap(toDisplayRect(rawNext.rect, rotation), siblings);
  const finalDelta = { x: delta.x + snap.dx, y: delta.y + snap.dy };
  if (ending) {
    void edits.move(mark, finalDelta, rotation);
    return;
  }
  updateGhost(layer, translateAnnotation(mark, finalDelta, rotation), rotation);
  renderSnapGuides(layer, snap.guides);
}

const HIDE_MOVE_HANDLE_TYPES = new Set(["stamp", "rectangle", "cloud", "polygon", "arrow"]);

export function moveHandle(props: AnnotationLayerProps) {
  const { edits, messages, rotation, pageIndex } = props;
  const mark = edits?.selected();
  if (!mark || !messages || mark.pageIndex !== pageIndex || !edits?.movable(mark)) return nothing;
  const box = toDisplayRect(mark.rect, rotation);
  // Keep the handle away from the label, so the text can still receive a double click.
  const x = box.x + box.width,
    y = box.y;
  const centerX = box.x + box.width / 2;
  const bottom = box.y + box.height;
  const hideMove = HIDE_MOVE_HANDLE_TYPES.has(mark.kind.type);
  const handle = isResizableAnnotation(mark)
    ? resolveResizeHandle(mark, rotation, props.pageWidth, props.pageHeight)
    : null;
  return html`${
    hideMove
      ? nothing
      : html`<button class="annotation-move" type="button" data-move-id=${mark.id}
   aria-label=${messages.moveAnnotation} title=${messages.moveAnnotationHint}
   ${elementStyle({ left: `clamp(0px, ${x * 100}% + 5px, 100% - 24px)`, top: `clamp(0px, ${y * 100}% - 26px, 100% - 24px)` })}>
     <svg aria-hidden="true" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
       <path d="M10 2v16M2 10h16M7 5l3-3 3 3M7 15l3 3 3-3M5 7l-3 3 3 3m10-6 3 3-3 3"/>
     </svg>
 </button>`
  }${
    isRotatableAnnotation(mark)
      ? html`<button class="annotation-rotate" type="button" data-rotate-id=${mark.id}
         aria-label="Rotate annotation" title="Drag to rotate (Shift snaps 15°)"
         ${elementStyle({ left: `calc(${centerX * 100}% - 10px)`, top: `clamp(0px, ${bottom * 100}% + 10px, 100% - 22px)` })}>
         <svg aria-hidden="true" width="12" height="12" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
           <path d="M16 10a6 6 0 1 1-1.7-4.2M16 3.5V7h-3.5"/>
         </svg>
       </button>`
      : nothing
  }${
    handle
      ? html`<button class="annotation-resize" type="button" data-resize-id=${mark.id}
         aria-label="Resize annotation" title="Drag to resize (Shift keeps aspect ratio)"
         ${elementStyle({ left: `calc(${handle.x * 100}% - 5px)`, top: `calc(${handle.y * 100}% - 5px)`, cursor: handle.cursor })}></button>`
      : nothing
  }`;
}

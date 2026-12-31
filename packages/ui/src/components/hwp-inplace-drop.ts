import type { HwpParagraphBox, PageInfo, VellumUiMessages } from "@vellum-sdk/core";
import {
  flushHwpDraftCommit,
  type HwpEditState,
  resolveViewerFromNode,
  runHwpEditCommand,
} from "../controllers/hwp-edit-controller.js";
import type { VellumViewerElement } from "../vellum-viewer.js";

export const HWP_PARA_DRAG_MIME = "application/x-vellum-hwp-para";

export interface HwpDropTarget {
  insertIndex: number;
  guideY: number;
  spacingBeforePt: number;
}

export interface HwpDropPreview extends HwpDropTarget {
  pageIndex: number;
}

interface DragState {
  dragging: boolean;
  preview: HwpDropPreview | null;
}

const DRAG_STATES = new WeakMap<HwpEditState, DragState>();

function getDragState(state: HwpEditState): DragState {
  let entry = DRAG_STATES.get(state);
  if (!entry) {
    entry = { dragging: false, preview: null };
    DRAG_STATES.set(state, entry);
  }
  return entry;
}

export function isHwpParaDragging(state: HwpEditState): boolean {
  return getDragState(state).dragging;
}

export function getHwpDropPreview(state: HwpEditState): HwpDropPreview | null {
  return getDragState(state).preview;
}

export function setHwpParaDragging(
  viewer: VellumViewerElement | undefined,
  state: HwpEditState,
  active: boolean,
): void {
  const drag = getDragState(state);
  drag.dragging = active;
  if (!active) drag.preview = null;
  viewer?.requestUpdate();
}

function isHwpParaDragEvent(event: DragEvent): boolean {
  const types = event.dataTransfer?.types;
  if (!types) return false;
  for (let i = 0; i < types.length; i++) {
    if (types[i] === HWP_PARA_DRAG_MIME) return true;
  }
  return false;
}

export function sortHwpBoxes(boxes: readonly HwpParagraphBox[]): HwpParagraphBox[] {
  return [...boxes].sort((a, b) => a.y - b.y || a.paraIndex - b.paraIndex);
}

/**
 * Computes the target paragraph insertion index, normalized guide Y `[0..1]`,
 * and optional `spacingBeforePt` when dropped below the last paragraph.
 */
export function computeDropTarget(
  boxes: readonly HwpParagraphBox[],
  relY: number,
  pageHeight: number,
): HwpDropTarget {
  const clampedY = Math.max(0, Math.min(1, relY));
  const ordered = sortHwpBoxes(boxes);
  const first = ordered[0];
  if (!first) {
    return {
      insertIndex: 0,
      guideY: Math.max(0.08, Math.min(0.9, clampedY)),
      spacingBeforePt: 0,
    };
  }
  if (clampedY < first.y + first.height / 2) {
    return {
      insertIndex: first.paraIndex,
      guideY: Math.max(0.01, first.y - 0.004),
      spacingBeforePt: 0,
    };
  }
  for (let i = 0; i < ordered.length - 1; i++) {
    const cur = ordered[i];
    const next = ordered[i + 1];
    if (!cur || !next) continue;
    if (clampedY < next.y + next.height / 2) {
      const gapMid = (cur.y + cur.height + next.y) / 2;
      return {
        insertIndex: next.paraIndex,
        guideY: Math.max(0.01, Math.min(0.94, gapMid)),
        spacingBeforePt: 0,
      };
    }
  }
  const last = ordered[ordered.length - 1];
  if (!last) return { insertIndex: 0, guideY: 0.08, spacingBeforePt: 0 };
  const lastBottom = last.y + last.height;
  const gapPx = Math.max(0, (clampedY - lastBottom) * Math.max(1, pageHeight));
  const spacingBeforePt = gapPx >= 6 ? Math.min(200, Math.round((gapPx * 0.75) / 2) * 2) : 0;
  const guideY =
    spacingBeforePt > 0 ? Math.min(0.94, clampedY) : Math.min(0.94, lastBottom + 0.006);
  return { insertIndex: last.paraIndex + 1, guideY, spacingBeforePt };
}

/** Inserts a paragraph at `paraIndex`, focuses it, and optionally applies `spacingBeforePt`. */
export function insertHwpParagraphAt(
  viewer: VellumViewerElement | undefined,
  state: HwpEditState,
  paraIndex: number,
  spacingBeforePt: number,
  messages: VellumUiMessages,
): void {
  if (!viewer) return;
  if (state.dirty) void flushHwpDraftCommit(viewer, state, messages);
  void runHwpEditCommand(
    viewer,
    state,
    { op: "insertParagraph", sectionIndex: state.sectionIndex, paraIndex, text: "" },
    () => {
      state.paraIndex = paraIndex;
      state.pendingFocusPara = paraIndex;
      state.spacingBeforePt = Math.max(spacingBeforePt, 0);
    },
    messages,
  );
  if (spacingBeforePt > 0) {
    void runHwpEditCommand(
      viewer,
      state,
      {
        op: "applyParaFormat",
        sectionIndex: state.sectionIndex,
        paraIndex,
        format: { spacingBeforePt },
      },
      undefined,
      messages,
    );
  }
}

export function handleHwpLayerDragOver(
  event: DragEvent,
  boxes: readonly HwpParagraphBox[],
  state: HwpEditState,
  page: PageInfo,
): void {
  const drag = getDragState(state);
  if (!drag.dragging && !isHwpParaDragEvent(event)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  const layer = event.currentTarget as HTMLElement;
  const rect = layer.getBoundingClientRect();
  if (rect.height <= 0) return;
  const relY = (event.clientY - rect.top) / rect.height;
  const target = computeDropTarget(boxes, relY, page.height);
  const prev = drag.preview;
  drag.dragging = true;
  drag.preview = { ...target, pageIndex: page.pageIndex };
  if (
    !prev ||
    prev.pageIndex !== page.pageIndex ||
    prev.insertIndex !== target.insertIndex ||
    prev.spacingBeforePt !== target.spacingBeforePt ||
    Math.abs(prev.guideY - target.guideY) > 0.002
  ) {
    resolveViewerFromNode(layer)?.requestUpdate();
  }
}

export function handleHwpLayerDragLeave(event: DragEvent, state: HwpEditState): void {
  const layer = event.currentTarget as HTMLElement;
  const related = event.relatedTarget;
  if (related instanceof Node && layer.contains(related)) return;
  const drag = getDragState(state);
  if (drag.preview) {
    drag.preview = null;
    resolveViewerFromNode(layer)?.requestUpdate();
  }
}

export function handleHwpLayerDrop(
  event: DragEvent,
  boxes: readonly HwpParagraphBox[],
  state: HwpEditState,
  page: PageInfo,
  messages: VellumUiMessages,
): void {
  const drag = getDragState(state);
  if (!drag.dragging && !isHwpParaDragEvent(event)) return;
  event.preventDefault();
  event.stopPropagation();
  const layer = event.currentTarget as HTMLElement;
  const rect = layer.getBoundingClientRect();
  const relY = rect.height > 0 ? (event.clientY - rect.top) / rect.height : 0.1;
  const target = computeDropTarget(boxes, relY, page.height);
  drag.dragging = false;
  drag.preview = null;
  insertHwpParagraphAt(
    resolveViewerFromNode(layer),
    state,
    target.insertIndex,
    target.spacingBeforePt,
    messages,
  );
}

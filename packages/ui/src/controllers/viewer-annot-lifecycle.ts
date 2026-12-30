import {
  type Annotation,
  type AnnotationPoint,
  getMessages,
  type VellumEngine,
  type VellumLocale,
  type ViewerState,
} from "@vellum-sdk/core";
import type { VellumViewerElement } from "../vellum-viewer.js";
import type { AnnotationController } from "./annotation-controller.js";
import type { AnnotationPlacement } from "./annotation-cursor.js";
import { clearActiveViewerHost } from "./keyboard-controller.js";
import { followKeyboard, unfollowKeyboard } from "./keyboard-inset.js";
import { fitLoadedPane } from "./workspace-layout.js";

const pendingText = new WeakMap<AnnotationController, string>();

export function setAnnotationInput(controller: AnnotationController, text: string) {
  pendingText.delete(controller);
  controller.noteText = text;
}

async function addTextAnnotation(
  controller: AnnotationController,
  engine: VellumEngine,
  mark: Annotation,
) {
  const text = controller.noteText;
  const doc = engine.getState?.().document;
  pendingText.set(controller, mark.id);
  controller.noteText = "";
  let id = "";
  try {
    id = await controller.addAnnotation(engine, mark);
    return id;
  } finally {
    if (pendingText.get(controller) === mark.id) {
      pendingText.delete(controller);
      if (!id && !controller.noteText && engine.getState?.().document === doc)
        controller.noteText = text;
    }
  }
}

function placeAnnotation(
  annotations: AnnotationController,
  engine: VellumEngine,
  annotation: Annotation,
  emitMutation: (p: Promise<unknown>) => void,
  onPlaced?: AnnotationPlacement,
): void {
  if (annotations.permissions.readOnly) return;
  // Consume only a completed gesture. Worker completion must not reset a newer tool.
  if (!annotations.keepSelectedTool) annotations.setTool("select");
  const text = annotation.kind.type === "note" || annotation.kind.type === "freeText";
  const document = engine.getState?.().document;
  const added = text
    ? addTextAnnotation(annotations, engine, annotation)
    : annotations.addAnnotation(engine, annotation);
  emitMutation(
    onPlaced
      ? added.then((id) => {
          if (id && engine.getState?.().document === document) onPlaced(id);
        })
      : added,
  );
}

export function handleViewerAnnotStart(
  annotations: AnnotationController,
  engine: VellumEngine,
  pageIndex: number,
  point: AnnotationPoint,
  viewerState: ViewerState | undefined,
  locale: VellumLocale,
  emitMutation: (p: Promise<unknown>) => void,
  requestUpdate: () => void,
  pressure?: number,
  onPlaced?: AnnotationPlacement,
): void {
  if (viewerState?.loading || annotations.permissions.readOnly) return;
  const note = annotations.startDraft(
    pageIndex,
    point,
    viewerState?.rotation ?? 0,
    getMessages(locale).ui.note,
    pressure,
  );
  if (note) placeAnnotation(annotations, engine, note, emitMutation, onPlaced);
  requestUpdate();
}

export function handleViewerAnnotEnd(
  annotations: AnnotationController,
  engine: VellumEngine,
  emitMutation: (p: Promise<unknown>) => void,
  requestUpdate: () => void,
  onPlaced?: AnnotationPlacement,
): void {
  const created = annotations.finishDraft();
  if (created) placeAnnotation(annotations, engine, created, emitMutation, onPlaced);
  requestUpdate();
}

export function createViewerAnnotHandlers(deps: {
  annotations: AnnotationController;
  getEngine: () => VellumEngine;
  getViewerState: () => ViewerState | undefined;
  getLocale: () => VellumLocale;
  emitMutation: (p: Promise<unknown>) => void;
  requestUpdate: () => void;
}) {
  const { annotations, getEngine, getViewerState, getLocale, emitMutation, requestUpdate } = deps;
  return {
    handleAnnotStart: (
      pageIndex: number,
      point: AnnotationPoint,
      pressure?: number,
      onPlaced?: AnnotationPlacement,
    ) =>
      handleViewerAnnotStart(
        annotations,
        getEngine(),
        pageIndex,
        point,
        getViewerState(),
        getLocale(),
        emitMutation,
        requestUpdate,
        pressure,
        onPlaced,
      ),
    handleAnnotEnd: (cancelled = false, onPlaced?: AnnotationPlacement) => {
      if (cancelled) {
        annotations.draft = null;
        requestUpdate();
        return;
      }
      handleViewerAnnotEnd(annotations, getEngine(), emitMutation, requestUpdate, onPlaced);
    },
  };
}

export function closeViewerSignatureModal(
  annotations: AnnotationController,
  patch: (next: Record<string, unknown>) => void,
  requestUpdate: () => void,
): void {
  patch({ signatureModalOpen: false });
  if (annotations.tool === "signature" && !annotations.pendingSignatureDataUrl) {
    annotations.setTool("select");
  }
  requestUpdate();
}

/** A narrow screen shows the page first, as wide as it fits, with the page list closed. */
const onDocumentLoad = (event: Event) => fitLoadedPane(event.currentTarget as VellumViewerElement);

export function bindViewerHostListeners(
  host: HTMLElement,
  onActivate: () => void,
  onKeyDown: (e: KeyboardEvent) => void,
): void {
  host.addEventListener("pointerdown", onActivate);
  host.addEventListener("focusin", onActivate);
  host.addEventListener("document-load", onDocumentLoad);
  followKeyboard(host);
  if (typeof window !== "undefined") window.addEventListener("keydown", onKeyDown);
}

export function unbindViewerHostListeners(
  host: HTMLElement,
  onActivate: () => void,
  onKeyDown: (e: KeyboardEvent) => void,
): void {
  host.removeEventListener("pointerdown", onActivate);
  host.removeEventListener("focusin", onActivate);
  host.removeEventListener("document-load", onDocumentLoad);
  clearActiveViewerHost(host);
  unfollowKeyboard(host);
  if (typeof window !== "undefined") window.removeEventListener("keydown", onKeyDown);
}

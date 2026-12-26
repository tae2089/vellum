import {
  type Annotation,
  type AnnotationPoint,
  getMessages,
  type VellumEngine,
  type VellumLocale,
  type ViewerState,
} from "@vellum/core";
import type { AnnotationController } from "./annotation-controller.js";
import { clearActiveViewerHost } from "./keyboard-controller.js";

function placeAnnotation(
  annotations: AnnotationController,
  engine: VellumEngine,
  annotation: Annotation,
  emitMutation: (p: Promise<unknown>) => void,
): void {
  if (annotations.permissions.readOnly) return;
  // Consume only a completed gesture. Worker completion must not reset a newer tool.
  if (!annotations.keepSelectedTool) annotations.setTool("select");
  emitMutation(annotations.addAnnotation(engine, annotation));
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
): void {
  if (viewerState?.loading || annotations.permissions.readOnly) return;
  const note = annotations.startDraft(
    pageIndex,
    point,
    viewerState?.rotation ?? 0,
    getMessages(locale).ui.note,
    pressure,
  );
  if (note) placeAnnotation(annotations, engine, note, emitMutation);
  requestUpdate();
}

export function handleViewerAnnotEnd(
  annotations: AnnotationController,
  engine: VellumEngine,
  emitMutation: (p: Promise<unknown>) => void,
  requestUpdate: () => void,
): void {
  const created = annotations.finishDraft();
  if (created) placeAnnotation(annotations, engine, created, emitMutation);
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
    handleAnnotStart: (pageIndex: number, point: AnnotationPoint, pressure?: number) =>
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
      ),
    handleAnnotEnd: (cancelled = false) => {
      if (cancelled) {
        annotations.draft = null;
        requestUpdate();
        return;
      }
      handleViewerAnnotEnd(annotations, getEngine(), emitMutation, requestUpdate);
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

export function bindViewerHostListeners(
  host: HTMLElement,
  onActivate: () => void,
  onKeyDown: (e: KeyboardEvent) => void,
): void {
  host.addEventListener("pointerdown", onActivate);
  host.addEventListener("focusin", onActivate);
  if (typeof window !== "undefined") window.addEventListener("keydown", onKeyDown);
}

export function unbindViewerHostListeners(
  host: HTMLElement,
  onActivate: () => void,
  onKeyDown: (e: KeyboardEvent) => void,
): void {
  host.removeEventListener("pointerdown", onActivate);
  host.removeEventListener("focusin", onActivate);
  clearActiveViewerHost(host);
  if (typeof window !== "undefined") window.removeEventListener("keydown", onKeyDown);
}

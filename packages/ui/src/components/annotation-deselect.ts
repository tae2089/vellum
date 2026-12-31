import type { AnnotationController } from "../controllers/annotation-controller.js";

type Press = { x: number; y: number; id: string; touch: boolean };
const presses = new WeakMap<EventTarget, Press>();

/** Remembers which annotation was selected when a press began anywhere in the page view. */
export function deselectPress(annotations: AnnotationController) {
  return {
    capture: true,
    handleEvent(event: PointerEvent) {
      const view = event.currentTarget as EventTarget;
      presses.delete(view);
      const id = annotations.selectedId;
      if (!id || !event.isPrimary || event.button !== 0) return;
      const touch = event.pointerType === "touch";
      presses.set(view, { id, x: event.clientX, y: event.clientY, touch });
    },
  };
}

/**
 * Clears the selection after a short press beside it. Annotations and their buttons stop
 * their own clicks, and a scroll or a pinch ends without one.
 */
export function deselectClick(
  annotations: AnnotationController,
  select: (id: string | null) => void,
) {
  return (event: MouseEvent) => {
    const view = event.currentTarget as EventTarget;
    const start = presses.get(view);
    presses.delete(view);
    if (!start || event.detail === 0 || start.id !== annotations.selectedId) return;
    if ((event.target as Element).closest(".annotation-move,.annotation-resize,.annotation-rotate"))
      return;
    // Shift and a click extend selected text, and dragging the mouse selects it. A finger
    // may slip a little: the browser sends no click once it scrolls.
    if (event.shiftKey) return;
    if (!start.touch && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 3) return;
    select(null);
  };
}

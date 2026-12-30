import type { AnnotationController } from "../controllers/annotation-controller.js";

type Press = { x: number; y: number; id: string };
const presses = new WeakMap<EventTarget, Press>();

/** Remembers which annotation was selected when a press began anywhere in the page view. */
export function deselectPress(annotations: AnnotationController) {
  return {
    capture: true,
    handleEvent(event: PointerEvent) {
      const view = event.currentTarget as EventTarget;
      presses.delete(view);
      const id = annotations.selectedId;
      if (!id || annotations.tool !== "select" || !event.isPrimary || event.button !== 0) return;
      presses.set(view, { id, x: event.clientX, y: event.clientY });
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
    if ((event.target as Element).closest(".annotation-move")) return;
    // Dragging the mouse selects text.
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 3) return;
    select(null);
  };
}

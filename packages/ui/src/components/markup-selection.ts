const presses = new WeakMap<Element, { x: number; y: number; id: string }>();

// Test rendered quads in reverse paint order to respect rotation and gaps between lines.
function markupAt(event: MouseEvent): HTMLElement | undefined {
  const slot = event.currentTarget as Element;
  const target = event.target as Element;
  const marks = slot.querySelectorAll<HTMLElement>(
    '.text-layer ~ .annotation-layer[data-tool="select"] :is(.annot-highlight, .annot-underline, .annot-strikeout)',
  );
  for (let i = marks.length - 1; i >= 0; i--) {
    const mark = marks[i];
    // A later annotation still takes precedence over any earlier highlights.
    if (!(target.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING)) break;
    const rect = mark.getBoundingClientRect();
    if (
      event.clientX >= rect.left &&
      event.clientX < rect.right &&
      event.clientY >= rect.top &&
      event.clientY < rect.bottom
    )
      return mark;
  }
}

// Only text should inherit the native press. Keep covered links and form fields inactive.
export const markupPress = {
  capture: true,
  handleEvent(event: PointerEvent) {
    const slot = event.currentTarget as Element;
    presses.delete(slot);
    const mark = markupAt(event);
    const id = mark?.dataset.annotId;
    if (!mark || !id) return;
    if (!(event.target as Element).closest(".text-layer")) {
      event.preventDefault();
      // Move keyboard focus away from other viewers without activating the covered field.
      mark.focus({ preventScroll: true });
    }
    if (event.isPrimary) {
      presses.set(slot, { id, x: event.clientX, y: event.clientY });
    }
  },
};

export function markupClick(select: (id: string) => void) {
  return {
    capture: true,
    handleEvent(event: MouseEvent) {
      const slot = event.currentTarget as Element;
      const start = presses.get(slot);
      presses.delete(slot);
      if (event.detail === 0) return; // Preserve keyboard activation.
      const id = markupAt(event)?.dataset.annotId;
      // A press or release on a covered part of a link must not follow the link.
      if (!start && !id) return;
      event.stopPropagation();
      event.preventDefault();
      if (event.button !== 0 || !start || start.id !== id) return;
      // Chromium rounds fractional pointer coordinates on click. A stationary click
      // inside a previous selection may still expose the old selected text.
      const dx = Math.abs(event.clientX - start.x);
      const dy = Math.abs(event.clientY - start.y);
      if (Math.max(dx, dy) >= 1 && slot.ownerDocument.getSelection()?.toString()) return;
      if (Math.hypot(dx, dy) <= 3) select(id);
    },
  };
}

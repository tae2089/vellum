export function handleThumbnailKey(
  event: KeyboardEvent,
  pageNumber: number,
  total: number,
  onFocus?: (page: number) => void,
): void {
  if (!onFocus || event.isComposing || event.keyCode === 229) return;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  let target: number;
  switch (event.key) {
    case "ArrowRight":
    case "ArrowDown":
      target = Math.min(total, pageNumber + 1);
      break;
    case "ArrowLeft":
    case "ArrowUp":
      target = Math.max(1, pageNumber - 1);
      break;
    case "Home":
      target = 1;
      break;
    case "End":
      target = total;
      break;
    default:
      return;
  }
  event.preventDefault();
  event.stopPropagation();
  onFocus(target);
}

export function focusThumbnail(root: ParentNode, pageNumber: number): boolean {
  const button = root.querySelector<HTMLButtonElement>(
    `[data-thumb-page="${pageNumber - 1}"] .thumb-select`,
  );
  if (!button) return false;
  button.focus({ preventScroll: true });
  button.scrollIntoView({ block: "nearest" });
  return true;
}

export function scrollThumbnailPanel(
  panel: HTMLElement,
  onScroll?: (scrollTop: number, clientHeight: number) => void,
): void {
  const focused = panel.querySelector(".thumb-select:focus");
  const visible = (button: Element) => {
    const bounds = panel.getBoundingClientRect();
    const rect = button.getBoundingClientRect();
    return rect.bottom > bounds.top && rect.top < bounds.bottom;
  };
  // The scroll estimate can drift by many rows. Keep the focused row mounted while visible.
  if (focused && visible(focused)) return;
  onScroll?.(panel.scrollTop, panel.clientHeight);
  if (!focused) return;
  queueMicrotask(() => {
    // Wheel scrolling can evict the old row. Preserve focus without undoing the scroll.
    if (!panel.isConnected || focused.isConnected) return;
    const buttons = panel.querySelectorAll<HTMLButtonElement>(".thumb-select");
    Array.from(buttons).find(visible)?.focus({ preventScroll: true });
  });
}

const FOCUSABLE_SELECTOR = [
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "a[href]",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

/**
 * Traps keyboard Tab / Shift+Tab focus inside a modal container and handles
 * Escape dismissal cleanly for WCAG 2.1 AA dialog compliance (#351).
 */
export function trapFocusInContainer(
  container: ParentNode,
  event: KeyboardEvent,
  onEscape?: () => void,
): boolean {
  if (event.key === "Escape") {
    event.preventDefault();
    onEscape?.();
    return true;
  }
  if (event.key !== "Tab") return false;
  const focusable = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  if (focusable.length === 0) return false;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active =
    (container instanceof ShadowRoot ? container.activeElement : document.activeElement) ?? null;

  if (event.shiftKey) {
    if (active === first || !focusable.includes(active as HTMLElement)) {
      event.preventDefault();
      last.focus();
      return true;
    }
    return false;
  }
  if (active === last || !focusable.includes(active as HTMLElement)) {
    event.preventDefault();
    first.focus();
    return true;
  }
  return false;
}

/** Handles ArrowLeft / ArrowRight / Home / End roving focus across a tablist. */
export function handleRovingTabKeyDown(
  tabs: readonly HTMLElement[],
  currentIndex: number,
  event: KeyboardEvent,
  onActivate?: (index: number) => void,
): number | null {
  if (tabs.length === 0) return null;
  let nextIdx: number | null = null;
  if (event.key === "ArrowRight") nextIdx = (currentIndex + 1) % tabs.length;
  else if (event.key === "ArrowLeft") nextIdx = (currentIndex - 1 + tabs.length) % tabs.length;
  else if (event.key === "Home") nextIdx = 0;
  else if (event.key === "End") nextIdx = tabs.length - 1;
  if (nextIdx === null) return null;
  event.preventDefault();
  tabs[nextIdx]?.focus();
  onActivate?.(nextIdx);
  return nextIdx;
}

/** Holds polite screen-reader announcement text for an `aria-live="polite"` region. */
export class A11yAnnouncer {
  message = "";

  announce(text: string): void {
    this.message = text.trim();
  }

  clear(): void {
    this.message = "";
  }
}

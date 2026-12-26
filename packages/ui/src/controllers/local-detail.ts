/**
 * Even non-bubbling events pass ancestor capture listeners in light DOM.
 * Keep the native payload empty and expose the values only during delivery
 * to listeners on the component itself.
 */
export function dispatchLocalDetail<T>(element: HTMLElement, type: string, detail: T): void {
  const event = new CustomEvent<T | null>(type, { detail: null });
  let payload: T | null = detail;
  Object.defineProperty(event, "detail", {
    get: () => (event.currentTarget === element ? payload : null),
  });
  try {
    element.dispatchEvent(event);
  } finally {
    payload = null;
  }
}

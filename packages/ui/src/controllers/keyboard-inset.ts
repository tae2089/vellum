import { focusedElement } from "./a11y-controller.js";

/** Browser bars take less than this from the visible page; an on-screen keyboard takes more. */
const MIN_KEYBOARD_PX = 120;
const TEXT_FIELD =
  "textarea, [contenteditable]:not([contenteditable=false]), input:not([type=button], [type=checkbox], [type=color], [type=file], [type=radio], [type=range], [type=reset], [type=submit])";

const followed = new WeakMap<HTMLElement, () => void>();

interface VirtualKeyboardLike extends EventTarget {
  readonly boundingRect?: { readonly height?: number };
}

function getVirtualKeyboard(): VirtualKeyboardLike | null {
  if (typeof navigator === "undefined") return null;
  const vk = (navigator as Navigator & { virtualKeyboard?: VirtualKeyboardLike }).virtualKeyboard;
  return vk && typeof vk.addEventListener === "function" ? vk : null;
}

/** Px of the page below what can be seen, when a keyboard opened for a field of this viewer. */
function keyboardCover(
  view: VisualViewport | null,
  vk: VirtualKeyboardLike | null,
  field: Element | null | undefined,
): number {
  if (!field?.matches(TEXT_FIELD)) return 0;
  const vkHeight = vk?.boundingRect?.height;
  if (typeof vkHeight === "number" && vkHeight > 0) return Math.round(vkHeight);
  if (!view) return 0;
  const pageHeight = document.documentElement.clientHeight;
  // Zoom shrinks the visible part as well, without a keyboard.
  const keyboard = pageHeight - view.height * view.scale;
  if (keyboard < MIN_KEYBOARD_PX) return 0;
  const below = pageHeight - view.offsetTop - view.height;
  return Math.max(0, Math.round(Math.min(below, keyboard)));
}

/**
 * Keeps the viewer above the on-screen keyboard (#4020). Uses `navigator.virtualKeyboard` when
 * available and falls back to `window.visualViewport` heuristics.
 */
export function followKeyboard(host: HTMLElement): void {
  const vk = getVirtualKeyboard();
  const view = typeof window === "undefined" ? null : window.visualViewport;
  if ((!vk && !view) || followed.has(host)) return;
  let frame = 0;
  let applied = 0;

  const set = (inset: number, cover: number) => {
    for (const [name, px] of [
      ["--vellum-keyboard-inset", inset],
      ["--vellum-keyboard-cover", cover],
    ] as const) {
      if (px > 0) host.style.setProperty(name, `${px}px`);
      else host.style.removeProperty(name);
    }
  };
  const update = () => {
    frame = 0;
    const field = host.matches(":focus-within") ? focusedElement(host) : null;
    const cover = keyboardCover(view, vk, field);
    const vkHeight = vk?.boundingRect?.height;
    let hidden = cover;
    if (view && !(typeof vkHeight === "number" && vkHeight > 0)) {
      const seenBottom = view.offsetTop + view.height;
      hidden = Math.round(host.getBoundingClientRect().bottom - seenBottom);
    }
    const inset = Math.min(cover, Math.max(0, hidden));
    set(inset, cover);
    if (inset > applied) field?.scrollIntoView({ block: "nearest" });
    applied = inset;
  };
  const schedule = () => {
    frame ||= requestAnimationFrame(update);
  };

  vk?.addEventListener("geometrychange", schedule);
  view?.addEventListener("resize", schedule);
  view?.addEventListener("scroll", schedule);
  host.addEventListener("focusin", schedule);
  host.addEventListener("focusout", schedule);
  followed.set(host, () => {
    cancelAnimationFrame(frame);
    vk?.removeEventListener("geometrychange", schedule);
    view?.removeEventListener("resize", schedule);
    view?.removeEventListener("scroll", schedule);
    host.removeEventListener("focusin", schedule);
    host.removeEventListener("focusout", schedule);
    set(0, 0);
  });
}

export function unfollowKeyboard(host: HTMLElement): void {
  followed.get(host)?.();
  followed.delete(host);
}

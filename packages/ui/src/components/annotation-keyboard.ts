import type { AnnotationPoint, VellumLocale, VellumUiMessages } from "@vellum-sdk/core";
import { html, nothing, type ReactiveElement, type TemplateResult } from "lit";
import { keyed } from "lit/directives/keyed.js";
import type { AnnotationTool } from "../controllers/annotation-controller.js";
import {
  type AnnotationCursor,
  CURSOR_STEP_PX,
  KEYBOARD_POINTER,
} from "../controllers/annotation-cursor.js";
import { elementStyle } from "../styles/element-style.js";
import type { AnnotationLayerProps } from "./annotation-layer.js";

/** What a page needs, besides what the mouse uses, to be drawn on with the keyboard. */
export interface PageCursorProps {
  cursor?: AnnotationCursor;
  isCurrentPage?: boolean;
  pageCount?: number;
  onGoToPage?: (pageNumber: number) => void;
}

const FAR_STEP_PX = 50;

const arrows = new Map([
  ["ArrowLeft", [-1, 0]],
  ["ArrowRight", [1, 0]],
  ["ArrowUp", [0, -1]],
  ["ArrowDown", [0, 1]],
]);
const pageKeys = new Map([
  ["PageUp", -1],
  ["PageDown", 1],
]);

const rootOf = (element: Element) => element.getRootNode() as ShadowRoot;
const viewerOf = (root: ShadowRoot) => root.host as ReactiveElement;
const clamp = (value: number) => Math.min(1, Math.max(0, value));

/** Lets the key finish its way up to the viewer first, then waits for what it changed. */
async function settled(root: ShadowRoot): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve));
  await viewerOf(root).updateComplete;
}

function usableCursor(props: AnnotationLayerProps): AnnotationCursor | null {
  return props.tool !== "select" && props.cursor?.allowed ? props.cursor : null;
}

/** The middle of what can be seen of the page, or of the whole page when none of it is seen. */
function startingPoint(
  layer: HTMLElement,
  page: DOMRectReadOnly,
  last?: AnnotationPoint,
): AnnotationPoint {
  const view = layer.closest(".viewport")?.getBoundingClientRect() ?? page;
  if (!page.width || !page.height) return { x: 0.5, y: 0.5 };
  const left = clamp((view.left - page.left) / page.width);
  const right = clamp((view.right - page.left) / page.width);
  const top = clamp((view.top - page.top) / page.height);
  const bottom = clamp((view.bottom - page.top) / page.height);
  if (left >= right || top >= bottom) return last ?? { x: 0.5, y: 0.5 };
  if (last && last.x >= left && last.x <= right && last.y >= top && last.y <= bottom) return last;
  return { x: (left + right) / 2, y: (top + bottom) / 2 };
}

async function redraw(layer: HTMLElement): Promise<void> {
  const viewer = viewerOf(rootOf(layer));
  viewer.requestUpdate();
  await viewer.updateComplete;
  layer
    .querySelector(".annotation-cursor")
    ?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
}

/** Focus moved by code from a key press. Browsers disagree on whether it is `:focus-visible`. */
let focusingByKey = false;

function focusByKey(target: HTMLElement | null): void {
  focusingByKey = true;
  target?.focus({ preventScroll: true });
  focusingByKey = false;
}

/** Shows the cursor when the page takes the keyboard. */
export function showCursor(event: FocusEvent, props: AnnotationLayerProps): void {
  const cursor = usableCursor(props);
  const layer = event.currentTarget as HTMLElement;
  // A press of the mouse focuses the page too, and needs no cursor.
  if (!cursor || event.target !== layer) return;
  if (!focusingByKey && !layer.matches(":focus-visible")) return;
  placeCursor(layer, cursor, props.pageIndex);
}

function placeCursor(layer: HTMLElement, cursor: AnnotationCursor, pageIndex: number): void {
  const last = cursor.at?.pageIndex === pageIndex ? cursor.at.point : undefined;
  const page = layer.getBoundingClientRect();
  cursor.setPosition(pageIndex, startingPoint(layer, page, last), page);
  void redraw(layer);
}

/** An open shape nobody can finish any more would keep the mouse from drawing. */
export function leaveCursor(event: FocusEvent, props: AnnotationLayerProps): void {
  const layer = event.currentTarget as HTMLElement;
  // Another window took the keyboard; the page has it again when the reader comes back.
  if (event.target !== layer || rootOf(layer).activeElement === layer) return;
  props.onPointerEnd(true, KEYBOARD_POINTER);
}

/** Back to the tool that was used, once the viewer has put it away. */
async function returnToTool(layer: HTMLElement, tool: AnnotationTool): Promise<void> {
  const root = rootOf(layer);
  await settled(root);
  if (layer.dataset.tool !== "select" || root.activeElement !== layer) return;
  root.querySelector<HTMLElement>(`button[data-tool="${tool}"]`)?.focus();
}

interface PageFocusRequest {
  layer: HTMLElement;
  pageIndex: number;
  cancel: () => void;
}

const pendingPageFocus = new WeakMap<ShadowRoot, PageFocusRequest>();

function watchPageFocus(
  root: ShadowRoot,
  layer: HTMLElement,
  pageIndex: number,
  props: AnnotationLayerProps,
) {
  const viewer = viewerOf(root);
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const controller = { hostDisconnected: cancel };
  const observer = new MutationObserver(tryFocus);

  function cancel() {
    observer.disconnect();
    lifetime.abort();
    viewer.removeController(controller);
    pendingPageFocus.delete(root);
  }

  function tryFocus() {
    if (signal.aborted) return;
    if (root.activeElement && root.activeElement !== layer) return cancel();
    if (layer.isConnected && layer.dataset.tool !== props.tool) return cancel();
    const target = root.querySelector<HTMLElement>(
      `.annotation-layer.drawing[data-page="${pageIndex}"][tabindex="0"]`,
    );
    if (!target) return;
    cancel();
    if (target === root.activeElement && props.cursor) {
      // One page at a time can reuse the already-focused element.
      placeCursor(target, props.cursor, pageIndex);
    } else {
      focusByKey(target);
    }
  }

  pendingPageFocus.set(root, { layer, pageIndex, cancel });
  viewer.addController(controller);
  viewer.addEventListener("document-load", cancel, { signal });
  viewer.addEventListener("document-close", cancel, { signal });
  const cancelOnFocus = (event: Event) => {
    if (event.composedPath()[0] !== layer) cancel();
  };
  // Focus changes within a shadow root need not bubble out to the document.
  root.addEventListener("focusin", cancelOnFocus, { signal });
  root.ownerDocument.addEventListener("focusin", cancelOnFocus, { capture: true, signal });
  observer.observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["class", "data-page", "data-tool", "tabindex"],
  });
  return { tryFocus, cancel };
}

function turnPage(layer: HTMLElement, props: AnnotationLayerProps, by: number): void {
  const root = rootOf(layer);
  const pending = pendingPageFocus.get(root);
  const current = pending?.layer === layer ? pending.pageIndex : props.pageIndex;
  const next = current + by;
  if (next < 0 || next >= (props.pageCount ?? 0) || !props.onGoToPage) return;

  pending?.cancel();
  const request = watchPageFocus(root, layer, next, props);
  try {
    props.onGoToPage(next + 1);
    request.tryFocus();
  } catch (error) {
    request.cancel();
    throw error;
  }
}

function press(layer: HTMLElement, props: AnnotationLayerProps, cursor: AnnotationCursor) {
  const { tool, pageIndex, draft } = props;
  if (!cursor.at) return;
  if (draft?.pointerId === KEYBOARD_POINTER && draft.pageIndex === pageIndex) {
    if (!cursor.canFinish()) {
      cursor.tell("tooSmall");
      return void redraw(layer);
    }
    props.onPointerEnd(false, KEYBOARD_POINTER, cursor.placing());
  } else {
    const drawing = props.onPointerStart(
      pageIndex,
      cursor.at.point,
      undefined,
      KEYBOARD_POINTER,
      "keyboard",
      cursor.placing(),
    );
    if (drawing) cursor.tell("started");
  }
  void redraw(layer);
  void returnToTool(layer, tool);
}

function move(layer: HTMLElement, props: AnnotationLayerProps, arrow: number[], far: boolean) {
  const { cursor, pageIndex } = props;
  const page = layer.getBoundingClientRect();
  if (!cursor?.at || !page.width || !page.height) return;
  const step = far ? FAR_STEP_PX : CURSOR_STEP_PX;
  const { x, y } = cursor.at.point;
  const point = {
    x: clamp(x + (arrow[0] * step) / page.width),
    y: clamp(y + (arrow[1] * step) / page.height),
  };
  if (point.x === x && point.y === y) cursor.tell("edge");
  else cursor.setPosition(pageIndex, point, page);
  props.onPointerMove(point, undefined, KEYBOARD_POINTER);
  void redraw(layer);
}

function cancel(event: KeyboardEvent, props: AnnotationLayerProps, cursor: AnnotationCursor) {
  const layer = event.currentTarget as HTMLElement;
  // Without an open shape the viewer puts the tool away, as it always has.
  if (props.draft?.pointerId !== KEYBOARD_POINTER) {
    cursor.cancelPlacement();
    void returnToTool(layer, props.tool);
    return;
  }
  event.stopPropagation();
  event.preventDefault();
  cursor.tell("cancelled");
  props.onPointerEnd(true, KEYBOARD_POINTER);
}

function usesShortcut(event: KeyboardEvent): boolean {
  const composing = event.isComposing || event.keyCode === 229;
  return event.altKey || event.ctrlKey || event.metaKey || composing;
}

/** Draws with the keyboard what the mouse would draw. Other keys stay with the viewer. */
export function drawByKey(event: KeyboardEvent, props: AnnotationLayerProps): void {
  const cursor = usableCursor(props);
  const layer = event.currentTarget as HTMLElement;
  if (!cursor || event.defaultPrevented || event.target !== layer || usesShortcut(event)) return;
  if (event.key === "Escape") {
    pendingPageFocus.get(rootOf(layer))?.cancel();
    cancel(event, props, cursor);
    return;
  }
  const arrow = arrows.get(event.key);
  const pageStep = pageKeys.get(event.key);
  if (!arrow && !pageStep && event.key !== "Enter" && event.key !== " ") return;
  event.stopPropagation();
  event.preventDefault();
  if (pageStep) {
    if (!props.draft && !event.repeat) turnPage(layer, props, pageStep);
  } else if (cursor.at?.pageIndex !== props.pageIndex) {
    // The mouse hid the cursor: the first key shows where it is and does nothing else.
    placeCursor(layer, cursor, props.pageIndex);
  } else if (arrow) move(layer, props, arrow, event.shiftKey);
  else if (!event.repeat) press(layer, props, cursor);
}

/** What a page tells assistive technology while the keyboard can place something on it. */
export function cursorLabel(props: AnnotationLayerProps): string | null {
  if (!usableCursor(props)) return null;
  const { messages, tool, pageIndex } = props;
  return (messages?.annotationKeysLabel ?? "{tool}")
    .replace("{tool}", messages?.[tool] ?? tool)
    .replace("{page}", String(pageIndex + 1));
}

function cursorHint(props: AnnotationLayerProps): string | undefined {
  const { tool, draft, messages } = props;
  if (draft) return messages?.annotationKeysFinish;
  const onePress =
    tool === "note" || tool === "freeText" || tool === "stamp" || tool === "signature";
  return onePress ? messages?.annotationKeysPlace : messages?.annotationKeysStart;
}

export function renderCursor(props: AnnotationLayerProps): TemplateResult | typeof nothing {
  const at = usableCursor(props)?.at;
  if (at?.pageIndex !== props.pageIndex) return nothing;
  const { x, y } = at.point;
  const side = `${x > 0.5 ? "before" : "after"} ${y > 0.5 ? "above" : "below"}`;
  return html`<div class="annotation-cursor" aria-hidden="true"
    ${elementStyle({ left: `${x * 100}%`, top: `${y * 100}%` })}
  ><span class="annotation-cursor-hint ${side}">${cursorHint(props)}</span></div>`;
}

/** Kept apart from the page news, which would otherwise be read again with every step. */
export function renderCursorStatus(
  cursor: AnnotationCursor,
  messages: VellumUiMessages,
  locale: VellumLocale = "en",
): TemplateResult {
  return html`<div class="sr-only" role="status" aria-live="polite" data-status="annotation-cursor"
  >${keyed(cursor.newsCount, html`<span>${cursor.status(messages, locale)}</span>`)}</div>`;
}

/** From a chosen tool to what it needs next: its own field first, or else the page. */
export async function focusForTool(root: ShadowRoot, tool: AnnotationTool): Promise<void> {
  await settled(root);
  const page = root.querySelector<HTMLElement>(
    `.annotation-layer.drawing[data-tool="${tool}"][tabindex="0"]`,
  );
  if (!page) return;
  const field =
    tool === "note" || tool === "freeText"
      ? root.querySelector<HTMLElement>(".note-input")
      : tool === "stamp"
        ? root.querySelector<HTMLElement>('.stamp-option[aria-pressed="true"]')
        : null;
  focusByKey(field ?? page);
}

/** A press of Enter or Space on a button is a click without a mouse count. */
export function byKeyboard(event: MouseEvent): ShadowRoot | null {
  return event.detail === 0 ? rootOf(event.currentTarget as Element) : null;
}

/** From a tool's own field to the page it is placed on. */
export async function focusPage(root: ShadowRoot): Promise<void> {
  await settled(root);
  focusByKey(root.querySelector('.annotation-layer.drawing[tabindex="0"]'));
}

import { formatErrorMessage, type PageTextContent, VellumError } from "@vellum-sdk/core";
import type { VellumViewerElement } from "../vellum-viewer.js";
import { collectDocumentText } from "./document-text.js";
import { dispatchViewerError } from "./load-failure.js";
import { selectionRange } from "./selection-copy.js";
import { viewerPermissions } from "./viewer-permissions.js";
import type { ViewportInterruption } from "./viewport-interruption.js";

interface DocumentSelection {
  viewport: HTMLElement;
  range: Range;
  controller: AbortController;
  valid: () => boolean;
  pending: Promise<string | undefined>;
  text?: string;
}

function selectVisibleText(viewport: HTMLElement): Range | undefined {
  const selection = viewport.ownerDocument.getSelection();
  const spans = viewport.querySelectorAll(".text-layer > span");
  if (!selection) return;
  if (!spans.length) {
    // A blank cover may be the only page in the DOM, even in a text document.
    selection.setBaseAndExtent(viewport, 0, viewport, 0);
    return selectionRange(viewport, true);
  }
  // WebKit ignores addRange() inside a shadow tree.
  const last = spans[spans.length - 1];
  selection.setBaseAndExtent(spans[0], 0, last, last.childNodes.length);
  return selectionRange(viewport);
}

function isSelectAll(event: KeyboardEvent) {
  return (
    !event.defaultPrevented &&
    !event.shiftKey &&
    !event.altKey &&
    !event.isComposing &&
    event.keyCode !== 229 &&
    (event.metaKey || event.ctrlKey) &&
    event.key.toLowerCase() === "a"
  );
}

function stillSelected({ viewport, range }: DocumentSelection): boolean {
  const current = selectionRange(viewport, true);
  return (
    !!current &&
    range.compareBoundaryPoints(Range.START_TO_START, current) === 0 &&
    range.compareBoundaryPoints(Range.END_TO_END, current) === 0
  );
}

async function copyPending(entry: DocumentSelection, report: () => void): Promise<void> {
  if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
    report();
    return;
  }
  // Reserve the trusted copy gesture now, without publishing a partial document.
  const content = entry.pending.then((text) => {
    if (text === undefined || !entry.valid() || !stillSelected(entry)) {
      throw new DOMException("Cancelled", "AbortError");
    }
    return new Blob([text], { type: "text/plain" });
  });
  // A denied write may never consume the item's promise.
  void content.catch(() => undefined);
  try {
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": content })]);
  } catch {
    const text = await entry.pending;
    if (text !== undefined && entry.valid() && stillSelected(entry)) report();
  }
}

/** Keep native highlighting local to the viewport. Unmounted pages need text only. */
export function bindDocumentSelection(
  host: VellumViewerElement,
  cached: ReadonlyMap<number, PageTextContent>,
  interruption: ViewportInterruption,
): void {
  let active: DocumentSelection | undefined;
  const allowed = () =>
    !host.inert && !host.disableTextSelection && viewerPermissions(host).canCopy;
  const cancel = () => {
    active?.controller.abort();
    active = undefined;
  };
  const report = () => {
    const error = new VellumError("COPY_FAILED", formatErrorMessage("COPY_FAILED", host.locale));
    dispatchViewerError(host, host.locale, error);
  };
  const onKey = (event: KeyboardEvent) => {
    if (!isSelectAll(event)) return;
    const viewport = event.composedPath()[0];
    if (!(viewport instanceof HTMLElement) || !viewport.matches("main.viewport")) return;
    event.preventDefault();
    cancel();
    const engine = host.getEngine();
    const doc = engine.getState().document;
    if (!doc || !allowed() || engine.getState().loading) return;
    const range = selectVisibleText(viewport);
    if (!range) return;
    const controller = new AbortController();
    const epoch = host.getLoadEpoch();
    const revision = engine.getEditRevision();
    const valid = () =>
      !controller.signal.aborted &&
      host.isConnected &&
      host.getEngine() === engine &&
      host.getLoadEpoch() === epoch &&
      engine.getState().document === doc &&
      !engine.getState().loading &&
      engine.getEditRevision() === revision &&
      allowed();
    const pending = collectDocumentText(engine, cached, controller.signal).then(
      (text) => {
        if (!valid() || !active) return;
        active.text = text;
        return text;
      },
      (error) => {
        if (valid() && !interruption.report(engine, error)) report();
        return undefined;
      },
    );
    active = { viewport, range, controller, pending, valid };
  };

  const onCopy = (event: ClipboardEvent) => {
    const entry = active;
    const path = event.composedPath();
    if (!entry || event.defaultPrevented || !path.includes(entry.viewport)) return;
    const target = path[0];
    if (target instanceof Element && target.closest("input, textarea, select, [contenteditable]")) {
      cancel();
      return;
    }
    if (!stillSelected(entry)) {
      cancel();
      return;
    }
    event.preventDefault();
    if (!entry.valid()) return;
    if (entry.text !== undefined) {
      event.clipboardData?.setData("text/plain", entry.text);
      return;
    }
    if (event.isTrusted) void copyPending(entry, report);
  };

  host.addController({
    hostConnected() {
      host.addEventListener("keydown", onKey);
      host.addEventListener("copy", onCopy, true);
      host.addEventListener("pointerdown", cancel, true);
      host.addEventListener("focusout", cancel);
      host.shadowRoot?.addEventListener("focusin", cancel);
    },
    hostUpdate() {
      if (active && !active.valid()) cancel();
    },
    hostDisconnected() {
      cancel();
      host.removeEventListener("keydown", onKey);
      host.removeEventListener("copy", onCopy, true);
      host.removeEventListener("pointerdown", cancel, true);
      host.removeEventListener("focusout", cancel);
      host.shadowRoot?.removeEventListener("focusin", cancel);
    },
  });
}

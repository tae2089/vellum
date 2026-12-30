import type { PageTextContent } from "@vellum-sdk/core";
import { formatSelection, type SelectionPart } from "./selection-text.js";

interface CopyOptions {
  pageTexts: ReadonlyMap<number, PageTextContent>;
  disableTextSelection?: boolean;
}

// A document selection may expose the shadow host instead of the selected glyphs.
export function selectionRange(viewport: Element, includeCaret = false): Range | undefined {
  const root = viewport.getRootNode() as ShadowRoot & { getSelection?: () => Selection | null };
  const selection = root.getSelection?.() ?? viewport.ownerDocument.getSelection();
  if (!selection?.rangeCount) return;
  const composed = selection.getComposedRanges?.({ shadowRoots: [root] })[0];
  const source = composed ?? selection.getRangeAt(0);
  if (!viewport.contains(source.startContainer) || !viewport.contains(source.endContainer)) return;
  const range = viewport.ownerDocument.createRange();
  range.setStart(source.startContainer, source.startOffset);
  range.setEnd(source.endContainer, source.endOffset);
  if (!range.collapsed || includeCaret) return range;
}

function intersectText(range: Range, element: Element): string {
  const start = element.contains(range.startContainer);
  const end = element.contains(range.endContainer);
  if (!start && !end) return element.textContent ?? "";
  const fragment = element.ownerDocument.createRange();
  fragment.selectNodeContents(element);
  if (start) fragment.setStart(range.startContainer, range.startOffset);
  if (end) fragment.setEnd(range.endContainer, range.endOffset);
  return fragment.toString();
}

function collectParts(viewport: Element, range: Range, options: CopyOptions) {
  const parts: SelectionPart[] = [];
  for (const layer of viewport.querySelectorAll(".page-slot > .text-layer")) {
    if (!range.intersectsNode(layer)) continue;
    const pageIndex = Number(layer.parentElement?.dataset.page);
    const page = options.pageTexts.get(pageIndex);
    if (!page) return;
    for (let i = 0; i < layer.children.length; i++) {
      const element = layer.children[i];
      if (!range.intersectsNode(element)) continue;
      const span = page.spans[i];
      if (!span || element.textContent !== span.text) return;
      const text = intersectText(range, element);
      if (text) parts.push({ pageIndex, span, text });
    }
  }
  return parts;
}

export function copyPageSelection(event: ClipboardEvent, options: CopyOptions): void {
  if (event.defaultPrevented || !event.clipboardData) return;
  const target = event.target;
  if (target instanceof Element && target.closest("input, textarea, select, [contenteditable]"))
    return;
  // A pre-existing selection can outlive a change to the host's copy policy.
  if (options.disableTextSelection && target instanceof Element && target.closest(".text-layer")) {
    event.preventDefault();
    return;
  }
  const viewport = event.currentTarget as Element;
  const range = selectionRange(viewport);
  if (!range) return;
  const parts = collectParts(viewport, range, options);
  if (!parts?.length) return;
  event.preventDefault();
  if (!options.disableTextSelection)
    event.clipboardData.setData("text/plain", formatSelection(parts));
}

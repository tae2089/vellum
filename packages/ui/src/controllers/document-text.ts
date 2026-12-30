import type { PageTextContent, VellumEngine, ViewerState } from "@vellum-sdk/core";
import { formatSelection, type SelectionPart } from "./selection-text.js";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

// Release ordinary page geometry as we go. A worksheet can span multiple pages,
// so keep its cells together until their shared leftmost column is known.
function documentText(mimeType: string) {
  const chunks: string[] = [];
  const cells: SelectionPart[] = [];

  function append(text: string): void {
    if (!text) return;
    const last = chunks.at(-1);
    if (last && !/[\r\n]$/.test(last) && !/^[\r\n]/.test(text)) chunks.push("\n");
    chunks.push(text);
  }

  function flushCells(): void {
    if (!cells.length) return;
    append(formatSelection(cells));
    cells.length = 0;
  }

  return {
    add(pageIndex: number, { spans, fullText }: PageTextContent) {
      // On blank worksheet pages fullText contains only the sheet name for search.
      if (!spans.length && mimeType === XLSX_MIME) return;
      const sheet = spans.find((span) => span.cell)?.cell?.sheetIndex;
      if (sheet !== undefined) {
        const previous = cells.find((part) => part.span.cell)?.span.cell?.sheetIndex;
        if (previous !== sheet) flushCells();
        for (const span of spans) cells.push({ pageIndex, span, text: span.text });
        return;
      }
      flushCells();
      append(
        spans.length
          ? formatSelection(spans.map((span) => ({ pageIndex, span, text: span.text })))
          : fullText,
      );
    },
    result() {
      flushCells();
      return chunks.join("");
    },
  };
}

/** Read in document order without changing the viewport text cache or rendering pages. */
export async function collectDocumentText(
  engine: VellumEngine,
  cached: ReadonlyMap<number, PageTextContent>,
  signal: AbortSignal,
): Promise<string> {
  const { document, loaded, loading } = engine.getState();
  const aborted = () => new DOMException("Document selection cancelled", "AbortError");
  if (!document || !loaded || loading || signal.aborted) throw aborted();

  let cancelled = false;
  let rejectPending: ((reason: DOMException) => void) | undefined;
  function cancel(): void {
    cancelled = true;
    rejectPending?.(aborted());
  }
  function checkState(state: ViewerState): void {
    if (!state.loaded || state.loading || state.document !== document) cancel();
  }
  function ensureCurrent(): void {
    checkState(engine.getState());
    if (cancelled || signal.aborted) throw aborted();
  }
  function read(index: number): Promise<PageTextContent> {
    // Some adapters do not observe AbortSignal. Stop waiting even in that case.
    return new Promise((resolve, reject) => {
      rejectPending = reject;
      engine.getPageText(index, { signal }).then(resolve, reject);
    });
  }

  const text = documentText(document.mimeType);
  const unsubscribe = engine.subscribe(checkState);
  signal.addEventListener("abort", cancel);
  try {
    for (let index = 0; index < document.pageCount; index++) {
      ensureCurrent();
      const page = cached.get(index) ?? (await read(index));
      rejectPending = undefined;
      ensureCurrent();
      text.add(index, page);
    }
    return text.result();
  } catch (error) {
    ensureCurrent();
    throw error;
  } finally {
    signal.removeEventListener("abort", cancel);
    unsubscribe();
  }
}

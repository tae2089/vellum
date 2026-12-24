import type { OutlineItem } from "../types.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { checkedMalloc } from "./wasm-memory.js";

const utf16Decoder = new TextDecoder("utf-16le");
export const MAX_OUTLINE_NODES = 5000;
export const MAX_OUTLINE_DEPTH = 64;

export function decodeBookmarkTitle(pdfium: PdfiumModule, bookmark: number): string {
  const byteLen = pdfium._FPDFBookmark_GetTitle(bookmark, 0, 0);
  if (byteLen <= 2) {
    return "";
  }
  const bufPtr = checkedMalloc(pdfium, byteLen, "bookmark title");
  try {
    pdfium._FPDFBookmark_GetTitle(bookmark, bufPtr, byteLen);
    const slice = pdfium.HEAPU8.subarray(bufPtr, bufPtr + byteLen - 2);
    return utf16Decoder.decode(slice);
  } finally {
    pdfium._free(bufPtr);
  }
}

export function collectOutline(
  pdfium: PdfiumModule,
  doc: number,
  firstBookmark: number,
  visited = new Set<number>(),
  depth = 0,
  state = { count: 0 },
): OutlineItem[] {
  if (depth >= MAX_OUTLINE_DEPTH || state.count >= MAX_OUTLINE_NODES) {
    return [];
  }
  const items: OutlineItem[] = [];
  let current = firstBookmark;
  while (current && state.count < MAX_OUTLINE_NODES) {
    if (visited.has(current)) {
      break;
    }
    visited.add(current);
    state.count += 1;
    const title = decodeBookmarkTitle(pdfium, current);
    const dest = pdfium._FPDFBookmark_GetDest(doc, current);
    const rawPageIdx = dest ? pdfium._FPDFDest_GetDestPageIndex(doc, dest) : -1;
    const child = pdfium._FPDFBookmark_GetFirstChild(doc, current);
    items.push({
      title,
      pageIndex: rawPageIdx >= 0 ? rawPageIdx : null,
      children:
        child && !visited.has(child)
          ? collectOutline(pdfium, doc, child, visited, depth + 1, state)
          : [],
    });
    current = pdfium._FPDFBookmark_GetNextSibling(doc, current);
  }
  return items;
}

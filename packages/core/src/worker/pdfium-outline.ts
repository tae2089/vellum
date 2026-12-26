import type { OutlineItem } from "../types.js";
import { isSafeExternalUrl } from "../url-policy.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { checkedMalloc, withWasmBuffers } from "./wasm-memory.js";

const utf16Decoder = new TextDecoder("utf-16le");
const utf8Decoder = new TextDecoder();
const PDFACTION_URI = 3;
export const MAX_OUTLINE_NODES = 5000;
export const MAX_OUTLINE_DEPTH = 64;

type BookmarkModule = PdfiumModule & {
  // biome-ignore lint/style/useNamingConvention: PDFium C ABI
  _FPDFBookmark_GetAction?(bookmark: number): number;
};

/** Preserve the original spelling, including query and fragment, after validation. */
export function httpBookmarkUri(value: string | undefined): string | undefined {
  const uri = value?.trim();
  if (!uri || !isSafeExternalUrl(uri)) return;
  try {
    const { protocol } = new URL(uri);
    if (protocol === "http:" || protocol === "https:") return uri;
  } catch {
    // A malformed target does not invalidate the rest of the outline.
  }
  return undefined;
}

function readBookmarkUri(pdfium: BookmarkModule, doc: number, bookmark: number) {
  const action = pdfium._FPDFBookmark_GetAction?.(bookmark);
  if (!action || pdfium._FPDFAction_GetType(action) !== PDFACTION_URI) return;
  const size = pdfium._FPDFAction_GetURIPath(doc, action, 0, 0);
  if (size <= 1) return;
  return withWasmBuffers(pdfium, ({ malloc }) => {
    const ptr = malloc(size, "bookmark URI");
    if (pdfium._FPDFAction_GetURIPath(doc, action, ptr, size) !== size) return;
    return httpBookmarkUri(utf8Decoder.decode(pdfium.HEAPU8.subarray(ptr, ptr + size - 1)));
  });
}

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
    const uri = rawPageIdx < 0 ? readBookmarkUri(pdfium, doc, current) : undefined;
    const child = pdfium._FPDFBookmark_GetFirstChild(doc, current);
    items.push({
      title,
      pageIndex: rawPageIdx >= 0 ? rawPageIdx : null,
      ...(uri ? { uri } : {}),
      children:
        child && !visited.has(child)
          ? collectOutline(pdfium, doc, child, visited, depth + 1, state)
          : [],
    });
    current = pdfium._FPDFBookmark_GetNextSibling(doc, current);
  }
  return items;
}

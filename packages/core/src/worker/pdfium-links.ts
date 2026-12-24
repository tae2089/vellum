import type { PageLink } from "../types.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { checkedMalloc } from "./wasm-memory.js";

const PDFACTION_GOTO = 1;
const PDFACTION_URI = 3;
const utf8Decoder = new TextDecoder("utf-8");

function readActionUri(pdfium: PdfiumModule, docHandle: number, action: number): string | null {
  const len = pdfium._FPDFAction_GetURIPath(docHandle, action, 0, 0);
  if (len <= 1) return null;
  const ptr = checkedMalloc(pdfium, len, "action URI");
  try {
    pdfium._FPDFAction_GetURIPath(docHandle, action, ptr, len);
    const bytes = pdfium.HEAPU8.subarray(ptr, ptr + len - 1);
    const uri = utf8Decoder.decode(bytes).trim();
    return uri.length > 0 ? uri : null;
  } finally {
    pdfium._free(ptr);
  }
}

function resolveLinkTarget(
  pdfium: PdfiumModule,
  docHandle: number,
  link: number,
): { uri: string | null; destPageIndex: number | null } {
  const directDest = pdfium._FPDFLink_GetDest(docHandle, link);
  if (directDest) {
    const idx = pdfium._FPDFDest_GetDestPageIndex(docHandle, directDest);
    if (idx >= 0) return { uri: null, destPageIndex: idx };
  }

  const action = pdfium._FPDFLink_GetAction(link);
  if (!action) return { uri: null, destPageIndex: null };
  const actionType = pdfium._FPDFAction_GetType(action);
  if (actionType === PDFACTION_GOTO) {
    const dest = pdfium._FPDFAction_GetDest(docHandle, action);
    const idx = dest ? pdfium._FPDFDest_GetDestPageIndex(docHandle, dest) : -1;
    return { uri: null, destPageIndex: idx >= 0 ? idx : null };
  }
  if (actionType === PDFACTION_URI) {
    return { uri: readActionUri(pdfium, docHandle, action), destPageIndex: null };
  }
  return { uri: null, destPageIndex: null };
}

function normalizeLinkRect(
  pdfium: PdfiumModule,
  rectPtr: number,
  pageWidth: number,
  pageHeight: number,
) {
  const b = rectPtr >> 2;
  const x1 = pdfium.HEAPF32[b];
  const y1 = pdfium.HEAPF32[b + 1];
  const x2 = pdfium.HEAPF32[b + 2];
  const y2 = pdfium.HEAPF32[b + 3];
  const left = Math.min(x1, x2);
  const right = Math.max(x1, x2);
  const bottom = Math.min(y1, y2);
  const top = Math.max(y1, y2);
  return {
    left: pageWidth > 0 ? Math.max(0, left / pageWidth) : 0,
    top: pageHeight > 0 ? Math.max(0, (pageHeight - top) / pageHeight) : 0,
    width: pageWidth > 0 ? Math.max(0, (right - left) / pageWidth) : 0,
    height: pageHeight > 0 ? Math.max(0, (top - bottom) / pageHeight) : 0,
  };
}

export function extractPageLinks(
  pdfium: PdfiumModule,
  docHandle: number,
  pageIndex: number,
  pageWidth: number,
  pageHeight: number,
): PageLink[] {
  const page = pdfium._FPDF_LoadPage(docHandle, pageIndex);
  if (!page) return [];
  const startPosPtr = checkedMalloc(pdfium, 4, "link cursor");
  let linkPtr = 0;
  let rectPtr = 0;
  try {
    linkPtr = checkedMalloc(pdfium, 4, "link pointer");
    rectPtr = checkedMalloc(pdfium, 16, "link rect");
  } catch (err) {
    pdfium._free(startPosPtr);
    if (linkPtr) pdfium._free(linkPtr);
    pdfium._FPDF_ClosePage(page);
    throw err;
  }
  pdfium.HEAP32[startPosPtr >> 2] = 0;

  try {
    const links: PageLink[] = [];
    let counter = 0;
    while (pdfium._FPDFLink_Enumerate(page, startPosPtr, linkPtr)) {
      const link = pdfium.HEAP32[linkPtr >> 2];
      if (!link) continue;
      if (!pdfium._FPDFLink_GetAnnotRect(link, rectPtr)) continue;
      const target = resolveLinkTarget(pdfium, docHandle, link);
      if (!target.uri && target.destPageIndex === null) continue;
      links.push({
        id: `${pageIndex}:link:${counter++}`,
        pageIndex,
        rect: normalizeLinkRect(pdfium, rectPtr, pageWidth, pageHeight),
        uri: target.uri,
        destPageIndex: target.destPageIndex,
      });
    }
    return links;
  } finally {
    pdfium._free(startPosPtr);
    pdfium._free(linkPtr);
    pdfium._free(rectPtr);
    pdfium._FPDF_ClosePage(page);
  }
}

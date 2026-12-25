import type { PdfBox } from "./pdfium-redaction.js";
import type { PartialRedactPdfiumModule } from "./pdfium-redaction-partial.js";
import { checkedMalloc } from "./wasm-memory.js";

export interface SurvivingTextRun {
  text: string;
  startLeft: number;
  startBottom: number;
}

function allocUtf16Le(pdfium: PartialRedactPdfiumModule, value: string): number {
  const ptr = checkedMalloc(pdfium, (value.length + 1) * 2, "partial redact utf16");
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    pdfium.HEAPU8[ptr + i * 2] = code & 0xff;
    pdfium.HEAPU8[ptr + i * 2 + 1] = (code >> 8) & 0xff;
  }
  pdfium.HEAPU8[ptr + value.length * 2] = 0;
  pdfium.HEAPU8[ptr + value.length * 2 + 1] = 0;
  return ptr;
}

function hasNonAsciiText(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 0x7f) return true;
  }
  return false;
}

function readCharCenter(
  pdfium: PartialRedactPdfiumModule,
  textPage: number,
  index: number,
  charBoxPtr: number,
): { cx: number; cy: number; left: number; bottom: number } | null {
  const ok = pdfium._FPDFText_GetCharBox(
    textPage,
    index,
    charBoxPtr,
    charBoxPtr + 8,
    charBoxPtr + 16,
    charBoxPtr + 24,
  );
  if (!ok) return null;
  const b = charBoxPtr >> 3;
  const left = pdfium.HEAPF64[b] ?? 0;
  const right = pdfium.HEAPF64[b + 1] ?? 0;
  const bottom = pdfium.HEAPF64[b + 2] ?? 0;
  const top = pdfium.HEAPF64[b + 3] ?? 0;
  return { cx: (left + right) / 2, cy: (bottom + top) / 2, left, bottom };
}

function pointInAnyBox(pt: { cx: number; cy: number }, boxes: PdfBox[]): boolean {
  return boxes.some(
    (r) => pt.cx >= r.left && pt.cx <= r.right && pt.cy >= r.bottom && pt.cy <= r.top,
  );
}

export function collectSurvivingRuns(
  pdfium: PartialRedactPdfiumModule,
  textPage: number,
  objText: string,
  startIdx: number,
  boxes: PdfBox[],
  charBoxPtr: number,
): { runs: SurvivingTextRun[]; maskedCount: number; maskedAll: string | null } {
  const chars = [...objText];
  const runs: SurvivingTextRun[] = [];
  const maskedChars = [...objText];
  let curText = "";
  let curLeft = 0;
  let curBottom = 0;
  let maskedCount = 0;
  const flush = () => {
    if (curText.trim()) {
      runs.push({ text: curText.trimEnd(), startLeft: curLeft, startBottom: curBottom });
    }
    curText = "";
  };

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i] ?? " ";
    const pt = readCharCenter(pdfium, textPage, startIdx + i, charBoxPtr);
    if (!/\s/.test(ch) && pt && pointInAnyBox(pt, boxes)) {
      flush();
      maskedChars[i] = " ";
      maskedCount += 1;
      continue;
    }
    if (!curText && /\s/.test(ch)) continue;
    if (!curText && pt) {
      curLeft = pt.left;
      curBottom = pt.bottom;
    }
    curText += ch;
  }
  flush();
  return {
    runs,
    maskedCount,
    maskedAll: maskedCount > 0 && runs.length > 0 ? maskedChars.join("") : null,
  };
}

function resolveBaselineY(
  pdfium: PartialRedactPdfiumModule,
  oldObj: number,
  matPtr: number,
): number | null {
  if (
    typeof pdfium._FPDFPageObj_GetMatrix !== "function" ||
    !pdfium._FPDFPageObj_GetMatrix(oldObj, matPtr)
  ) {
    return null;
  }
  const base = matPtr >> 2;
  return Math.abs(pdfium.HEAPF32[base + 1] ?? 0) < 1e-3 ? (pdfium.HEAPF32[base + 5] ?? null) : null;
}

function buildRunTextObj(
  pdfium: PartialRedactPdfiumModule,
  docHandle: number,
  fontPtr: number,
  fontSize: number,
  run: SurvivingTextRun,
  baselineY: number | null,
): number {
  const textObj = pdfium._FPDFPageObj_NewTextObj?.(docHandle, fontPtr, fontSize) ?? 0;
  if (!textObj) return 0;
  const txtPtr = allocUtf16Le(pdfium, run.text);
  const ok = pdfium._FPDFText_SetText?.(textObj, txtPtr) === 1;
  pdfium._free(txtPtr);
  if (!ok) {
    pdfium._FPDFPageObj_Destroy(textObj);
    return 0;
  }
  pdfium._FPDFPageObj_Transform?.(textObj, 1, 0, 0, 1, run.startLeft, baselineY ?? run.startBottom);
  return textObj;
}

export function emitSplitTextRuns(
  pdfium: PartialRedactPdfiumModule,
  docHandle: number,
  page: number,
  oldObj: number,
  runs: SurvivingTextRun[],
): boolean {
  if (
    !docHandle ||
    typeof pdfium._FPDFPageObj_NewTextObj !== "function" ||
    typeof pdfium._FPDFPageObj_Transform !== "function" ||
    typeof pdfium._FPDFText_SetText !== "function" ||
    runs.some((r) => hasNonAsciiText(r.text))
  ) {
    return false;
  }
  const sizePtr = checkedMalloc(pdfium, 4, "split redact font size");
  const matPtr = checkedMalloc(pdfium, 24, "split redact matrix");
  const fontBytes = new TextEncoder().encode("Helvetica");
  const fontPtr = checkedMalloc(pdfium, fontBytes.byteLength + 1, "split redact font");
  pdfium.HEAPU8.set(fontBytes, fontPtr);
  pdfium.HEAPU8[fontPtr + fontBytes.byteLength] = 0;
  const created: number[] = [];
  try {
    const fontSize = pdfium._FPDFTextObj_GetFontSize?.(oldObj, sizePtr)
      ? Math.max(1, pdfium.HEAPF32[sizePtr >> 2] ?? 12)
      : 12;
    const baselineY = resolveBaselineY(pdfium, oldObj, matPtr);
    for (const run of runs) {
      const obj = buildRunTextObj(pdfium, docHandle, fontPtr, fontSize, run, baselineY);
      if (!obj) {
        for (const c of created) pdfium._FPDFPageObj_Destroy(c);
        return false;
      }
      created.push(obj);
    }
    if (!pdfium._FPDFPage_RemoveObject(page, oldObj)) {
      for (const c of created) pdfium._FPDFPageObj_Destroy(c);
      return false;
    }
    pdfium._FPDFPageObj_Destroy(oldObj);
    for (const c of created) pdfium._FPDFPage_InsertObject(page, c);
    return true;
  } finally {
    pdfium._free(fontPtr);
    pdfium._free(matPtr);
    pdfium._free(sizePtr);
  }
}

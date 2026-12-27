import type { PdfBox } from "./pdfium-redaction.js";
import { type Matrix6, multiplyMatrices } from "./pdfium-redaction-geometry.js";
import type { PartialRedactPdfiumModule } from "./pdfium-redaction-partial.js";
import { chargeWork, type PageTextWorkBudget } from "./pdfium-redaction-text-cache.js";
import { checkedMalloc } from "./wasm-memory.js";

export type TextMatrix6 = Matrix6;

export interface SplitTextEmitOptions {
  parentMatrix?: Matrix6;
  ownerForm?: number;
  insertIndex?: number;
}

export interface SurvivingTextRun {
  text: string;
  startLeft: number;
  startBottom: number;
  originX?: number;
  originY?: number;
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

function readCharOrigin(
  pdfium: PartialRedactPdfiumModule,
  textPage: number,
  index: number,
  originPtr: number,
): { ox: number; oy: number } | null {
  if (typeof pdfium._FPDFText_GetCharOrigin !== "function") return null;
  if (!pdfium._FPDFText_GetCharOrigin(textPage, index, originPtr, originPtr + 8)) return null;
  const b = originPtr >> 3;
  return { ox: pdfium.HEAPF64[b] ?? 0, oy: pdfium.HEAPF64[b + 1] ?? 0 };
}

// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
interface LooseCharBoxModule extends PartialRedactPdfiumModule {
  _FPDFText_GetLooseCharBox?: (tp: number, idx: number, rectPtr: number) => number;
}
// biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

function readLooseFallbackBox(
  pdfium: PartialRedactPdfiumModule,
  textPage: number,
  index: number,
  loosePtr: number,
): PdfBox | null {
  const fn = (pdfium as LooseCharBoxModule)._FPDFText_GetLooseCharBox;
  if (typeof fn !== "function" || !fn(textPage, index, loosePtr)) return null;
  const b = loosePtr >> 2;
  const left = pdfium.HEAPF32[b] ?? 0;
  const top = pdfium.HEAPF32[b + 1] ?? 0;
  const right = pdfium.HEAPF32[b + 2] ?? 0;
  const bottom = pdfium.HEAPF32[b + 3] ?? 0;
  return {
    left: Math.min(left, right),
    right: Math.max(left, right),
    bottom: Math.min(bottom, top),
    top: Math.max(bottom, top),
  };
}

/**
 * Reads a character's page-space bounding box, falling back to `FPDFText_GetLooseCharBox`
 * and font-size inflation when unembedded CJK fonts report zero height (#699).
 */
export function readSafeCharBox(
  pdfium: PartialRedactPdfiumModule,
  textPage: number,
  index: number,
  charBoxPtr: number,
): PdfBox | null {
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
  let left = pdfium.HEAPF64[b] ?? 0;
  let right = pdfium.HEAPF64[b + 1] ?? 0;
  let bottom = pdfium.HEAPF64[b + 2] ?? 0;
  let top = pdfium.HEAPF64[b + 3] ?? 0;
  if (Math.abs(top - bottom) < 0.5 || Math.abs(right - left) < 0.5) {
    const loose = readLooseFallbackBox(pdfium, textPage, index, charBoxPtr + 32);
    if (loose && loose.top - loose.bottom >= 0.5) {
      left = Math.min(left, loose.left);
      right = Math.max(right, loose.right);
      bottom = loose.bottom;
      top = loose.top;
    } else {
      const fs = Math.max(6, pdfium._FPDFText_GetFontSize?.(textPage, index) ?? 12);
      if (Math.abs(top - bottom) < 0.5) {
        top = bottom + fs * 0.85;
        bottom = bottom - fs * 0.2;
      }
      if (Math.abs(right - left) < 0.5) right = left + fs * 0.6;
    }
  }
  return {
    left: Math.min(left, right),
    right: Math.max(left, right),
    bottom: Math.min(bottom, top),
    top: Math.max(bottom, top),
  };
}

function readCharCenter(
  pdfium: PartialRedactPdfiumModule,
  textPage: number,
  index: number,
  charBoxPtr: number,
): { cx: number; cy: number; left: number; bottom: number; ox?: number; oy?: number } | null {
  const safe = readSafeCharBox(pdfium, textPage, index, charBoxPtr);
  if (!safe) return null;
  const origin = readCharOrigin(pdfium, textPage, index, charBoxPtr + 32);
  return {
    cx: (safe.left + safe.right) / 2,
    cy: (safe.bottom + safe.top) / 2,
    left: safe.left,
    bottom: safe.bottom,
    ox: origin?.ox,
    oy: origin?.oy,
  };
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
  budget?: PageTextWorkBudget,
): { runs: SurvivingTextRun[]; maskedCount: number; maskedAll: string | null } {
  const chars = [...objText];
  if (budget) chargeWork(budget, chars.length);
  const runs: SurvivingTextRun[] = [];
  const maskedChars = [...objText];
  let curText = "";
  let curLeft = 0;
  let curBottom = 0;
  let curOriginX: number | undefined;
  let curOriginY: number | undefined;
  let maskedCount = 0;
  const flush = () => {
    if (curText.trim()) {
      runs.push({
        text: curText.trimEnd(),
        startLeft: curLeft,
        startBottom: curBottom,
        originX: curOriginX,
        originY: curOriginY,
      });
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
      curOriginX = pt.ox;
      curOriginY = pt.oy;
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

interface TextStyleSnapshot {
  fontHandle: number;
  fontSize: number;
  matrix: [number, number, number, number, number, number];
  hasMatrix: boolean;
  fillColor: [number, number, number, number] | null;
}

function readTextStyleSnapshot(
  pdfium: PartialRedactPdfiumModule,
  oldObj: number,
  sizePtr: number,
  matPtr: number,
): TextStyleSnapshot {
  const fontHandle = pdfium._FPDFTextObj_GetFont?.(oldObj) ?? 0;
  const fontSize = pdfium._FPDFTextObj_GetFontSize?.(oldObj, sizePtr)
    ? Math.max(0.1, pdfium.HEAPF32[sizePtr >> 2] ?? 12)
    : 12;
  let hasMatrix = false;
  let matrix: [number, number, number, number, number, number] = [1, 0, 0, 1, 0, 0];
  if (
    typeof pdfium._FPDFPageObj_GetMatrix === "function" &&
    pdfium._FPDFPageObj_GetMatrix(oldObj, matPtr)
  ) {
    const base = matPtr >> 2;
    hasMatrix = true;
    matrix = [
      pdfium.HEAPF32[base] ?? 1,
      pdfium.HEAPF32[base + 1] ?? 0,
      pdfium.HEAPF32[base + 2] ?? 0,
      pdfium.HEAPF32[base + 3] ?? 1,
      pdfium.HEAPF32[base + 4] ?? 0,
      pdfium.HEAPF32[base + 5] ?? 0,
    ];
  }
  let fillColor: [number, number, number, number] | null = null;
  if (typeof pdfium._FPDFPageObj_GetFillColor === "function") {
    const cPtr = matPtr; // reuse scratch when done reading matrix
    const copyMat = [...matrix] as [number, number, number, number, number, number];
    if (pdfium._FPDFPageObj_GetFillColor(oldObj, cPtr, cPtr + 4, cPtr + 8, cPtr + 12)) {
      const cb = cPtr >> 2;
      fillColor = [
        (pdfium.HEAP32[cb] ?? 0) >>> 0,
        (pdfium.HEAP32[cb + 1] ?? 0) >>> 0,
        (pdfium.HEAP32[cb + 2] ?? 0) >>> 0,
        (pdfium.HEAP32[cb + 3] ?? 255) >>> 0,
      ];
    }
    matrix = copyMat;
  }
  return { fontHandle, fontSize, matrix, hasMatrix, fillColor };
}

function buildRunTextObj(
  pdfium: PartialRedactPdfiumModule,
  docHandle: number,
  fontPtr: number,
  style: TextStyleSnapshot,
  run: SurvivingTextRun,
  useOrigFont: boolean,
  parentMatrix?: Matrix6,
): number {
  const textObj = useOrigFont
    ? (pdfium._FPDFPageObj_CreateTextObj?.(docHandle, style.fontHandle, style.fontSize) ?? 0)
    : (pdfium._FPDFPageObj_NewTextObj?.(docHandle, fontPtr, style.fontSize) ?? 0);
  if (!textObj) return 0;
  const txtPtr = allocUtf16Le(pdfium, run.text);
  const ok = pdfium._FPDFText_SetText?.(textObj, txtPtr) === 1;
  pdfium._free(txtPtr);
  if (!ok) {
    pdfium._FPDFPageObj_Destroy(textObj);
    return 0;
  }
  if (style.fillColor) {
    pdfium._FPDFPageObj_SetFillColor(
      textObj,
      style.fillColor[0],
      style.fillColor[1],
      style.fillColor[2],
      style.fillColor[3],
    );
  }
  const effective = parentMatrix ? multiplyMatrices(parentMatrix, style.matrix) : style.matrix;
  const [a, b, c, d] = effective;
  const tx = run.originX ?? run.startLeft;
  const ty =
    run.originY ?? (style.hasMatrix && Math.abs(b) < 1e-3 ? effective[5] : run.startBottom);
  if (style.hasMatrix && typeof pdfium._FPDFPageObj_SetMatrix === "function") {
    const matPtr = checkedMalloc(pdfium, 24, "split run matrix");
    try {
      pdfium.HEAPF32.set([a, b, c, d, tx, ty], matPtr >> 2);
      pdfium._FPDFPageObj_SetMatrix(textObj, matPtr);
    } finally {
      pdfium._free(matPtr);
    }
  } else {
    pdfium._FPDFPageObj_Transform?.(textObj, a, b, c, d, tx, ty);
  }
  return textObj;
}

function insertCreatedTextObjects(
  pdfium: PartialRedactPdfiumModule,
  page: number,
  created: number[],
  insertIndex?: number,
): void {
  let idx = insertIndex;
  for (const c of created) {
    if (idx !== undefined && typeof pdfium._FPDFPage_InsertObjectAtIndex === "function") {
      pdfium._FPDFPage_InsertObjectAtIndex(page, c, idx++);
    } else pdfium._FPDFPage_InsertObject(page, c);
  }
}

export function emitSplitTextObjects(
  pdfium: PartialRedactPdfiumModule,
  docHandle: number,
  page: number,
  oldObj: number,
  runs: SurvivingTextRun[],
  options?: SplitTextEmitOptions,
): { ok: boolean; insertedCount: number } {
  if (!docHandle || typeof pdfium._FPDFText_SetText !== "function") {
    return { ok: false, insertedCount: 0 };
  }
  const sizePtr = checkedMalloc(pdfium, 4, "split redact font size");
  const matPtr = checkedMalloc(pdfium, 24, "split redact matrix");
  const fontBytes = new TextEncoder().encode("Helvetica");
  const fontPtr = checkedMalloc(pdfium, fontBytes.byteLength + 1, "split redact font");
  pdfium.HEAPU8.set(fontBytes, fontPtr);
  pdfium.HEAPU8[fontPtr + fontBytes.byteLength] = 0;
  const created: number[] = [];
  const cleanup = () => {
    for (const c of created) pdfium._FPDFPageObj_Destroy(c);
  };
  try {
    const style = readTextStyleSnapshot(pdfium, oldObj, sizePtr, matPtr);
    const canCreateOrig =
      style.fontHandle > 0 && typeof pdfium._FPDFPageObj_CreateTextObj === "function";
    const canCreateFallback =
      typeof pdfium._FPDFPageObj_NewTextObj === "function" &&
      runs.every((r) => !hasNonAsciiText(r.text));
    if (!canCreateOrig && !canCreateFallback) return { ok: false, insertedCount: 0 };
    for (const run of runs) {
      const obj = buildRunTextObj(
        pdfium,
        docHandle,
        fontPtr,
        style,
        run,
        canCreateOrig,
        options?.parentMatrix,
      );
      if (!obj) {
        cleanup();
        return { ok: false, insertedCount: 0 };
      }
      created.push(obj);
    }
    const removed = options?.ownerForm
      ? pdfium._FPDFFormObj_RemoveObject(options.ownerForm, oldObj)
      : pdfium._FPDFPage_RemoveObject(page, oldObj);
    if (!removed) {
      cleanup();
      return { ok: false, insertedCount: 0 };
    }
    pdfium._FPDFPageObj_Destroy(oldObj);
    insertCreatedTextObjects(pdfium, page, created, options?.insertIndex);
    return { ok: true, insertedCount: created.length };
  } finally {
    pdfium._free(fontPtr);
    pdfium._free(matPtr);
    pdfium._free(sizePtr);
  }
}

export function emitSplitTextRuns(
  pdfium: PartialRedactPdfiumModule,
  docHandle: number,
  page: number,
  oldObj: number,
  runs: SurvivingTextRun[],
): boolean {
  return emitSplitTextObjects(pdfium, docHandle, page, oldObj, runs).ok;
}

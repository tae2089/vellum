import { VellumError } from "../errors.js";
import type { PdfBox } from "./pdfium-redaction.js";
import { pdfBoxesIntersect } from "./pdfium-redaction.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { withWasmBuffers } from "./wasm-memory.js";

const FPDF_ANNOT_POPUP = 16;
const FPDF_ANNOT_WIDGET = 20;
const FORM_INFO_BYTES = 160;
const ANNOT_AP_MODES = [0, 1, 2] as const;

const REDACT_ANNOT_KEYS = [
  "Contents",
  "Subj",
  "T",
  "V",
  "DV",
  "RV",
  "AS",
  "TU",
  "TM",
  "RC",
  "DS",
  "DA",
  "E",
  "Alt",
  "ActualText",
  "State",
  "StateModel",
  "M",
  "CreationDate",
  "NM",
] as const;

let activeAnnotNameCollector: Set<string> | null = null;
let activeRemovedAnnotCount = 0;

/** Captures removed annotation `/NM` names and count during a redaction pass (#1558). */
export function withRedactedAnnotNameCollector<T>(
  names: Set<string>,
  fn: () => T,
): { result: T; removedAnnotCount: number } {
  const prevNames = activeAnnotNameCollector;
  const prevCount = activeRemovedAnnotCount;
  activeAnnotNameCollector = names;
  activeRemovedAnnotCount = 0;
  try {
    const result = fn();
    return { result, removedAnnotCount: activeRemovedAnnotCount };
  } finally {
    const collectedCount = activeRemovedAnnotCount;
    if (prevNames) for (const nm of names) prevNames.add(nm);
    activeAnnotNameCollector = prevNames;
    activeRemovedAnnotCount = prevCount + collectedCount;
  }
}

// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
export interface AnnotRedactPdfiumModule extends PdfiumModule {
  _FPDFPage_RemoveAnnot?: (page: number, index: number) => number;
  _FORM_SetFocusedAnnot?: (formHandle: number, annot: number) => number;
  _FORM_SelectAllText?: (formHandle: number, page: number) => number;
  _FORM_ReplaceSelection?: (formHandle: number, page: number, wsTextPtr: number) => void;
  _FORM_ForceToKillFocus?: (formHandle: number) => number;
}
// biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

function readAnnotBox(pdfium: PdfiumModule, annot: number, rectPtr: number): PdfBox | null {
  if (!pdfium._FPDFAnnot_GetRect(annot, rectPtr)) return null;
  const base = rectPtr >> 2;
  const x1 = pdfium.HEAPF32[base];
  const y1 = pdfium.HEAPF32[base + 1];
  const x2 = pdfium.HEAPF32[base + 2];
  const y2 = pdfium.HEAPF32[base + 3];
  return {
    left: Math.min(x1, x2),
    bottom: Math.min(y1, y2),
    right: Math.max(x1, x2),
    top: Math.max(y1, y2),
  };
}

function readAnnotStringKey(pdfium: AnnotRedactPdfiumModule, annot: number, key: string): string {
  if (typeof pdfium._FPDFAnnot_GetStringValue !== "function") return "";
  return withWasmBuffers(pdfium, ({ malloc, utf8 }) => {
    const keyPtr = utf8(key, "annot read key");
    const len = pdfium._FPDFAnnot_GetStringValue?.(annot, keyPtr, 0, 0) ?? 0;
    if (len <= 2) return "";
    const bufPtr = malloc(len, "annot read buf");
    pdfium._FPDFAnnot_GetStringValue?.(annot, keyPtr, bufPtr, len);
    return new TextDecoder("utf-16le").decode(pdfium.HEAPU8.subarray(bufPtr, bufPtr + len - 2));
  });
}

function readLinkedAnnotIndex(
  pdfium: AnnotRedactPdfiumModule,
  page: number,
  annot: number,
  key: string,
): number | null {
  if (
    typeof pdfium._FPDFAnnot_HasKey !== "function" ||
    typeof pdfium._FPDFAnnot_GetLinkedAnnot !== "function" ||
    typeof pdfium._FPDFPage_GetAnnotIndex !== "function"
  ) {
    return null;
  }
  const linked = withWasmBuffers(pdfium, ({ utf8 }) => {
    const keyPtr = utf8(key, "annot link key");
    if (!pdfium._FPDFAnnot_HasKey?.(annot, keyPtr)) return 0;
    return pdfium._FPDFAnnot_GetLinkedAnnot?.(annot, keyPtr) ?? 0;
  });
  if (!linked) return null;
  try {
    const idx = pdfium._FPDFPage_GetAnnotIndex(page, linked);
    return idx >= 0 ? idx : null;
  } finally {
    pdfium._FPDFPage_CloseAnnot(linked);
  }
}

function clearAnnotDisplayData(pdfium: AnnotRedactPdfiumModule, annot: number): void {
  if (typeof pdfium._FPDFAnnot_SetAP === "function") {
    for (const mode of ANNOT_AP_MODES) {
      pdfium._FPDFAnnot_SetAP(annot, mode, 0);
    }
  }
  if (typeof pdfium._FPDFAnnot_SetStringValue !== "function") return;
  withWasmBuffers(pdfium, ({ utf8, utf16 }) => {
    const emptyPtr = utf16("", "empty utf16 string");
    for (const key of REDACT_ANNOT_KEYS) {
      const keyPtr = utf8(key, "annot field key");
      pdfium._FPDFAnnot_SetStringValue(annot, keyPtr, emptyPtr);
    }
  });
}

function clearWidgetValueViaFormEnv(
  pdfium: AnnotRedactPdfiumModule,
  docHandle: number,
  page: number,
  annot: number,
): void {
  withWasmBuffers(pdfium, ({ malloc, utf16 }) => {
    if (
      !docHandle ||
      typeof pdfium._FPDFAnnot_GetSubtype !== "function" ||
      pdfium._FPDFAnnot_GetSubtype(annot) !== FPDF_ANNOT_WIDGET ||
      typeof pdfium._FORM_SetFocusedAnnot !== "function" ||
      typeof pdfium._FORM_SelectAllText !== "function" ||
      typeof pdfium._FORM_ReplaceSelection !== "function" ||
      typeof pdfium._FORM_ForceToKillFocus !== "function"
    ) {
      return;
    }
    const infoPtr = malloc(FORM_INFO_BYTES, "redact form info");
    pdfium.HEAPU8.fill(0, infoPtr, infoPtr + FORM_INFO_BYTES);
    pdfium.HEAP32[infoPtr >> 2] = 1;
    const emptyPtr = utf16("", "redact empty utf16");
    const formHandle = pdfium._FPDFDOC_InitFormFillEnvironment(docHandle, infoPtr);
    try {
      if (!formHandle) return;
      pdfium._FORM_OnAfterLoadPage(page, formHandle);
      try {
        pdfium._FORM_SetFocusedAnnot(formHandle, annot);
        pdfium._FORM_SelectAllText(formHandle, page);
        pdfium._FORM_ReplaceSelection(formHandle, page, emptyPtr);
        pdfium._FORM_ForceToKillFocus(formHandle);
      } finally {
        pdfium._FORM_OnBeforeClosePage(page, formHandle);
      }
    } finally {
      if (formHandle) pdfium._FPDFDOC_ExitFormFillEnvironment(formHandle);
    }
  });
}

function readAnnotFieldName(
  pdfium: AnnotRedactPdfiumModule,
  docHandle: number,
  page: number,
  annot: number,
): string | null {
  if (
    !docHandle ||
    typeof pdfium._FPDFAnnot_GetSubtype !== "function" ||
    pdfium._FPDFAnnot_GetSubtype(annot) !== FPDF_ANNOT_WIDGET ||
    typeof pdfium._FPDFAnnot_GetFormFieldName !== "function"
  ) {
    return null;
  }
  return withWasmBuffers(pdfium, ({ malloc }) => {
    const infoPtr = malloc(FORM_INFO_BYTES, "redact name info");
    pdfium.HEAPU8.fill(0, infoPtr, infoPtr + FORM_INFO_BYTES);
    pdfium.HEAP32[infoPtr >> 2] = 1;
    const formHandle = pdfium._FPDFDOC_InitFormFillEnvironment(docHandle, infoPtr);
    try {
      if (!formHandle) return null;
      pdfium._FORM_OnAfterLoadPage(page, formHandle);
      try {
        const len = pdfium._FPDFAnnot_GetFormFieldName(formHandle, annot, 0, 0);
        if (len <= 2) return null;
        const bufPtr = malloc(len, "redact field name");
        pdfium._FPDFAnnot_GetFormFieldName(formHandle, annot, bufPtr, len);
        return new TextDecoder("utf-16le").decode(pdfium.HEAPU8.subarray(bufPtr, bufPtr + len - 2));
      } finally {
        pdfium._FORM_OnBeforeClosePage(page, formHandle);
      }
    } finally {
      if (formHandle) pdfium._FPDFDOC_ExitFormFillEnvironment(formHandle);
    }
  });
}

interface AnnotGraphNode {
  index: number;
  hit: boolean;
  isPopup: boolean;
  popupIndex: number | null;
  parentIndex: number | null;
  irtIndex: number | null;
}

function expandLinkedAnnotTargets(nodes: readonly AnnotGraphNode[], targets: Set<number>): void {
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of nodes) {
      const addPopup =
        targets.has(node.index) && node.popupIndex !== null && !targets.has(node.popupIndex);
      if (addPopup && node.popupIndex !== null) {
        targets.add(node.popupIndex);
        changed = true;
      }
      const addSelf =
        (node.parentIndex !== null && targets.has(node.parentIndex)) ||
        (node.irtIndex !== null && targets.has(node.irtIndex));
      if (!targets.has(node.index) && addSelf) {
        targets.add(node.index);
        changed = true;
      }
    }
  }
}

function collectAnnotTargets(
  pdfium: AnnotRedactPdfiumModule,
  page: number,
  annotCount: number,
  boxes: PdfBox[],
  boundsPtr: number,
): Set<number> {
  const nodes: AnnotGraphNode[] = [];
  for (let i = 0; i < annotCount; i++) {
    const annot = pdfium._FPDFPage_GetAnnot(page, i);
    if (!annot) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Failed to inspect annotation ${i} during redaction.`,
      );
    }
    try {
      const annotBox = readAnnotBox(pdfium, annot, boundsPtr);
      if (!annotBox) {
        throw new VellumError(
          "PAGE_OPERATION_FAILED",
          `Failed to read bounds for annotation ${i} during redaction.`,
        );
      }
      const isPopup =
        typeof pdfium._FPDFAnnot_GetSubtype === "function" &&
        pdfium._FPDFAnnot_GetSubtype(annot) === FPDF_ANNOT_POPUP;
      nodes.push({
        index: i,
        hit: boxes.some((target) => pdfBoxesIntersect(annotBox, target)),
        isPopup,
        popupIndex: readLinkedAnnotIndex(pdfium, page, annot, "Popup"),
        parentIndex: isPopup ? readLinkedAnnotIndex(pdfium, page, annot, "Parent") : null,
        irtIndex: readLinkedAnnotIndex(pdfium, page, annot, "IRT"),
      });
    } finally {
      pdfium._FPDFPage_CloseAnnot(annot);
    }
  }
  const targets = new Set<number>(nodes.filter((n) => n.hit).map((n) => n.index));
  // Expand transitively to linked /Popup, popup /Parent, and /IRT replies (#1558).
  expandLinkedAnnotTargets(nodes, targets);
  return targets;
}

function redactAnnotAtIndex(
  pdfium: AnnotRedactPdfiumModule,
  docHandle: number,
  page: number,
  index: number,
  redactedFieldNames?: Set<string>,
  redactedAnnotNames?: Set<string>,
): void {
  const annot = pdfium._FPDFPage_GetAnnot(page, index);
  if (!annot) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Failed to load annotation ${index} for redaction cleanup.`,
    );
  }
  let closed = false;
  try {
    const nm = readAnnotStringKey(pdfium, annot, "NM").trim();
    if (nm) {
      redactedAnnotNames?.add(nm);
      activeAnnotNameCollector?.add(nm);
    }
    const fieldName = redactedFieldNames
      ? readAnnotFieldName(pdfium, docHandle, page, annot)
      : null;
    if (fieldName && redactedFieldNames) redactedFieldNames.add(fieldName);
    clearWidgetValueViaFormEnv(pdfium, docHandle, page, annot);
    clearAnnotDisplayData(pdfium, annot);
    pdfium._FPDFPage_CloseAnnot(annot);
    closed = true;
    if (
      typeof pdfium._FPDFPage_RemoveAnnot !== "function" ||
      !pdfium._FPDFPage_RemoveAnnot(page, index)
    ) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        "Failed to remove redacted annotation from page.",
      );
    }
  } finally {
    if (!closed) {
      pdfium._FPDFPage_CloseAnnot(annot);
    }
  }
}

export function redactPageAnnotations(
  pdfium: AnnotRedactPdfiumModule,
  docHandle: number,
  page: number,
  boxes: PdfBox[],
  boundsPtr: number,
  redactedFieldNames?: Set<string>,
  redactedAnnotNames?: Set<string>,
): number {
  if (
    typeof pdfium._FPDFPage_GetAnnotCount !== "function" ||
    typeof pdfium._FPDFPage_GetAnnot !== "function" ||
    typeof pdfium._FPDFAnnot_GetRect !== "function"
  ) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "PDFium annotation APIs are unavailable; cannot safely redact page annotations.",
    );
  }
  const annotCount = pdfium._FPDFPage_GetAnnotCount(page);
  if (annotCount <= 0) return 0;
  const targets = collectAnnotTargets(pdfium, page, annotCount, boxes, boundsPtr);
  if (targets.size === 0) return 0;
  let removed = 0;
  for (let i = annotCount - 1; i >= 0; i--) {
    if (!targets.has(i)) continue;
    redactAnnotAtIndex(pdfium, docHandle, page, i, redactedFieldNames, redactedAnnotNames);
    removed++;
    if (activeAnnotNameCollector) activeRemovedAnnotCount++;
  }
  return removed;
}

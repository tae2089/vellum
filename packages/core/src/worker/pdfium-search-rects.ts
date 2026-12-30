import type { PdfiumModule } from "./pdfium-types.js";

// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
interface LooseCharBoxPdfium extends PdfiumModule {
  _FPDFText_GetLooseCharBox?: (tp: number, idx: number, p: number) => number;
}
// biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

function isFullwidthCodePoint(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x11ff) ||
    (cp >= 0x2e80 && cp <= 0x9fff) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xff01 && cp <= 0xff60)
  );
}

function estimateFallbackWidth(
  pdfium: PdfiumModule,
  textPage: number,
  startIndex: number,
  end: number,
  count: number,
): number {
  const fs = Math.max(6, pdfium._FPDFText_GetFontSize?.(textPage, startIndex) ?? 12);
  const getUnicode = pdfium._FPDFText_GetUnicode;
  if (typeof getUnicode !== "function") return fs * 0.6 * Math.max(1, count);
  let widthRatio = 0;
  for (let idx = startIndex; idx < end; idx++) {
    widthRatio += isFullwidthCodePoint(getUnicode(textPage, idx)) ? 1.0 : 0.6;
  }
  return fs * widthRatio;
}

/**
 * Expands zero-height/zero-width `FPDFText_GetRect` bounds (common for unembedded CJK fonts)
 * using `FPDFText_GetLooseCharBox` and per-character CJK/Latin font-size fallback (#699).
 */
export function expandDegenerateRect(
  pdfium: PdfiumModule,
  textPage: number,
  startIndex: number,
  count: number,
  left: number,
  top: number,
  right: number,
  bottom: number,
  rectPtr: number,
): { left: number; top: number; right: number; bottom: number } {
  let l = left;
  let r = right;
  let b = Math.min(bottom, top);
  let t = Math.max(bottom, top);
  if (t - b >= 0.5 && r - l >= 0.5) return { left: l, top: t, right: r, bottom: b };

  const looseFn = (pdfium as LooseCharBoxPdfium)._FPDFText_GetLooseCharBox;
  const end = Math.max(startIndex + 1, startIndex + count);
  for (let idx = startIndex; idx < end; idx++) {
    if (typeof looseFn === "function" && looseFn(textPage, idx, rectPtr)) {
      const f = rectPtr >> 2;
      const ll = pdfium.HEAPF32[f] ?? 0;
      const lt = pdfium.HEAPF32[f + 1] ?? 0;
      const lr = pdfium.HEAPF32[f + 2] ?? 0;
      const lb = pdfium.HEAPF32[f + 3] ?? 0;
      l = Math.min(l, Math.min(ll, lr));
      r = Math.max(r, Math.max(ll, lr));
      b = Math.min(b, Math.min(lb, lt));
      t = Math.max(t, Math.max(lb, lt));
    }
  }
  if (t - b < 0.5) {
    const fs = Math.max(6, pdfium._FPDFText_GetFontSize?.(textPage, startIndex) ?? 12);
    t = b + fs * 0.85;
    b = b - fs * 0.2;
  }
  if (r - l < 0.5) {
    r = l + estimateFallbackWidth(pdfium, textPage, startIndex, end, count);
  }
  return { left: l, top: t, right: r, bottom: b };
}

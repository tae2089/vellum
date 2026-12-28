import type { PageTextContent, TextSpan } from "../types.js";
import { pdfRectToNormalized } from "./pdfium-coords.js";
import { spanAngle } from "./pdfium-text-angle.js";
import { slantedGlyph, slantedSpans } from "./pdfium-text-skew.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { checkedMalloc } from "./wasm-memory.js";

export interface RawCharBox {
  index: number;
  char: string;
  left: number;
  right: number;
  bottom: number;
  top: number;
  fontSize: number;
}

interface PendingSpan {
  text: string;
  left: number;
  right: number;
  bottom: number;
  top: number;
  fontSize: number;
  charStart: number;
  charEnd: number;
}

function flushSpan(span: PendingSpan, pageWidth: number, pageHeight: number): TextSpan {
  const safeW = pageWidth > 0 ? pageWidth : 1;
  const safeH = pageHeight > 0 ? pageHeight : 1;
  return {
    text: span.text,
    rect: {
      left: span.left / safeW,
      top: (safeH - span.top) / safeH,
      width: Math.max(0, span.right - span.left) / safeW,
      height: Math.max(0, span.top - span.bottom) / safeH,
    },
    fontSize: span.fontSize,
    charStart: span.charStart,
    charEnd: span.charEnd,
  };
}

function shouldBreakSpan(prev: PendingSpan, next: RawCharBox): boolean {
  const lineHeight = Math.max(prev.top - prev.bottom, prev.fontSize, next.fontSize, 8);
  const verticalShift = Math.abs(next.bottom - prev.bottom);
  if (verticalShift > lineHeight * 0.45) {
    return true;
  }
  const horizontalGap = next.left - prev.right;
  return (
    horizontalGap > Math.max(prev.fontSize, next.fontSize, 8) * 1.6 || horizontalGap < -lineHeight
  );
}

function isBreakControlChar(ch: string): boolean {
  return ch === "\r" || ch === "\n" || ch === "\0";
}

function isZeroBox(ch: RawCharBox): boolean {
  return ch.right <= ch.left && ch.top <= ch.bottom;
}

export function groupCharsIntoSpans(
  chars: RawCharBox[],
  pageWidth: number,
  pageHeight: number,
): TextSpan[] {
  const spans: TextSpan[] = [];
  let current: PendingSpan | null = null;

  const commitCurrent = () => {
    if (current && current.text.trim().length > 0) {
      spans.push(flushSpan(current, pageWidth, pageHeight));
    }
    current = null;
  };

  for (const raw of chars) {
    if (isBreakControlChar(raw.char)) {
      commitCurrent();
      continue;
    }
    if (isZeroBox(raw)) {
      if (current && raw.char === " ") {
        current.text += " ";
        current.charEnd = raw.index;
      }
      continue;
    }

    if (!current || shouldBreakSpan(current, raw)) {
      commitCurrent();
      current = {
        text: raw.char,
        left: raw.left,
        right: raw.right,
        bottom: raw.bottom,
        top: raw.top,
        fontSize: raw.fontSize,
        charStart: raw.index,
        charEnd: raw.index,
      };
      continue;
    }

    current.text += raw.char;
    current.right = Math.max(current.right, raw.right);
    current.left = Math.min(current.left, raw.left);
    current.bottom = Math.min(current.bottom, raw.bottom);
    current.top = Math.max(current.top, raw.top);
    current.fontSize = Math.max(current.fontSize, raw.fontSize);
    current.charEnd = raw.index;
  }

  commitCurrent();
  return spans;
}

export function extractPageText(
  pdfium: PdfiumModule,
  page: number,
  pageIndex: number,
  pageWidth: number,
  pageHeight: number,
): PageTextContent {
  const textPage = pdfium._FPDFText_LoadPage(page);
  if (!textPage) {
    return { pageIndex, pageWidth, pageHeight, fullText: "", spans: [] };
  }

  const boxPtr = checkedMalloc(pdfium, 32, "char box buffer");
  const chars: RawCharBox[] = [];
  const slanted: NonNullable<ReturnType<typeof slantedGlyph>>[] = [];
  let skewed: TextSpan[] = [];
  let fullText = "";
  let grouped: TextSpan[] = [];

  try {
    const count = pdfium._FPDFText_CountChars(textPage);
    for (let i = 0; i < count; i++) {
      const code = pdfium._FPDFText_GetUnicode(textPage, i);
      if (code === 0) {
        continue;
      }
      // PDFium emits U+0002 (GetUnicode) / U+FFFE (GetText) for soft/EOL hyphens; keep 1 UTF-16 unit as U+00AD (#1427).
      const ch = code === 0x0002 || code === 0xfffe ? "\u00ad" : String.fromCodePoint(code);
      fullText += ch;

      const ok = pdfium._FPDFText_GetCharBox(
        textPage,
        i,
        boxPtr,
        boxPtr + 8,
        boxPtr + 16,
        boxPtr + 24,
      );
      if (!ok) {
        continue;
      }
      const base = boxPtr >> 3;
      const left = pdfium.HEAPF64[base];
      const right = pdfium.HEAPF64[base + 1];
      const bottom = pdfium.HEAPF64[base + 2];
      const top = pdfium.HEAPF64[base + 3];
      const rawFontSize = pdfium._FPDFText_GetFontSize(textPage, i);
      const boxHeight = Math.abs(top - bottom);
      const size = boxHeight > rawFontSize * 1.15 ? boxHeight : rawFontSize;
      // A slanted glyph's box is a square around it; its line is found by its origin instead.
      const glyph = slantedGlyph(pdfium, textPage, { index: i, char: ch, fontSize: rawFontSize });
      if (glyph) {
        slanted.push(glyph);
        continue;
      }
      chars.push({
        index: i,
        char: ch,
        left,
        right,
        bottom,
        top,
        fontSize: size,
      });
    }
    const quarters = pdfium._FPDFPage_GetRotation?.(page) ?? 0;
    grouped = groupCharsIntoSpans(chars, pageWidth, pageHeight).map((span) => {
      const angle = spanAngle(pdfium, textPage, span.charStart, quarters);
      return angle ? { ...span, angle } : span;
    });
    skewed = slantedSpans(pdfium, page, slanted, quarters, pageWidth, pageHeight);
  } finally {
    pdfium._free(boxPtr);
    pdfium._FPDFText_ClosePage(textPage);
  }

  return {
    pageIndex,
    pageWidth,
    pageHeight,
    fullText,
    spans: [...placed(grouped), ...skewed].sort((a, b) => a.charStart - b.charStart),
  };

  function placed(spans: TextSpan[]) {
    return spans.map((span) => {
      const pdfLeft = span.rect.left * pageWidth;
      const pdfTop = pageHeight - span.rect.top * pageHeight;
      const pdfRight = (span.rect.left + span.rect.width) * pageWidth;
      const pdfBottom = pageHeight - (span.rect.top + span.rect.height) * pageHeight;
      return {
        ...span,
        rect: pdfRectToNormalized(pdfium, page, pdfLeft, pdfTop, pdfRight, pdfBottom, {
          width: pageWidth,
          height: pageHeight,
        }),
      };
    });
  }
}

import type { DocxAlign, DocxRun, DocxRunStyle } from "./docx-types.js";

export interface PositionedRun {
  text: string;
  x: number;
  width: number;
  style: DocxRunStyle;
  hyperlink?: string;
}

function isCjk(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x11ff) ||
    (code >= 0x3000 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xff00 && code <= 0xffef)
  );
}

export function estimateTextWidth(text: string, style: DocxRunStyle): number {
  let width = 0;
  for (const ch of text) {
    if (ch === "\n") continue;
    if (ch === "\t") {
      width += style.fontSize * 1.6;
      continue;
    }
    const code = ch.codePointAt(0) ?? 32;
    if (isCjk(code)) width += style.fontSize * 0.96;
    else if (ch === " ") width += style.fontSize * 0.3;
    else width += style.fontSize * 0.56;
  }
  return style.bold ? width * 1.06 : width;
}

export function toAlignedOffset(align: DocxAlign, contentWidth: number, lineWidth: number): number {
  if (align === "center") return Math.max(0, (contentWidth - lineWidth) / 2);
  if (align === "right") return Math.max(0, contentWidth - lineWidth);
  return 0;
}

export function wrapRuns(
  runs: DocxRun[],
  maxWidth: number,
): { runs: PositionedRun[]; width: number; height: number }[] {
  const safeMax = Math.max(40, maxWidth);
  const lines: { runs: PositionedRun[]; width: number; height: number }[] = [];
  let curRuns: PositionedRun[] = [];
  let curX = 0;
  let curMaxFont = 11;

  const flush = () => {
    if (curRuns.length === 0) return;
    lines.push({ runs: curRuns, width: curX, height: curMaxFont * 1.45 });
    curRuns = [];
    curX = 0;
    curMaxFont = 11;
  };

  for (const run of runs) {
    let buffer = "";
    let bufWidth = 0;
    const pushBuffer = () => {
      if (!buffer) return;
      curRuns.push({
        text: buffer,
        x: curX,
        width: bufWidth,
        style: run.style,
        ...(run.hyperlink ? { hyperlink: run.hyperlink } : {}),
      });
      curX += bufWidth;
      curMaxFont = Math.max(curMaxFont, run.style.fontSize);
      buffer = "";
      bufWidth = 0;
    };

    for (const ch of run.text) {
      if (ch === "\n") {
        pushBuffer();
        if (curRuns.length > 0) {
          flush();
        } else {
          lines.push({ runs: [], width: 0, height: run.style.fontSize * 1.45 });
        }
        continue;
      }
      const chW = estimateTextWidth(ch, run.style);
      if (curX + bufWidth + chW > safeMax && (curRuns.length > 0 || buffer.length > 0)) {
        pushBuffer();
        flush();
        if (ch === " ") continue;
      }
      buffer += ch;
      bufWidth += chW;
    }
    pushBuffer();
  }
  flush();
  return lines;
}

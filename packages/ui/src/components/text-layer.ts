import type { NormalizedRect, PageTextContent, Rotation } from "@vellum/core";
import { html, nothing, type TemplateResult } from "lit";

export function transformNormalizedRect(rect: NormalizedRect, rotation: Rotation): NormalizedRect {
  switch (rotation) {
    case 90:
      return {
        left: 1 - rect.top - rect.height,
        top: rect.left,
        width: rect.height,
        height: rect.width,
      };
    case 180:
      return {
        left: 1 - rect.left - rect.width,
        top: 1 - rect.top - rect.height,
        width: rect.width,
        height: rect.height,
      };
    case 270:
      return {
        left: rect.top,
        top: 1 - rect.left - rect.width,
        width: rect.height,
        height: rect.width,
      };
    default:
      return { ...rect };
  }
}

let measureCtx: CanvasRenderingContext2D | null | undefined;

function getMeasureCtx(): CanvasRenderingContext2D | null {
  if (measureCtx !== undefined) return measureCtx;
  if (typeof document === "undefined") {
    measureCtx = null;
    return null;
  }
  measureCtx = document.createElement("canvas").getContext("2d");
  return measureCtx;
}

export function measureTextWidthPx(text: string, fontSizePx: number): number {
  const ctx = getMeasureCtx();
  if (!ctx || !text) return 0;
  ctx.font = `${fontSizePx.toFixed(2)}px system-ui, sans-serif`;
  return ctx.measureText(text).width;
}

export function renderTextLayer(
  content: PageTextContent | undefined,
  zoom: number,
  rotation: Rotation,
): TemplateResult | typeof nothing {
  if (!content || content.spans.length === 0) {
    return nothing;
  }
  const swapped = rotation === 90 || rotation === 270;
  const pageWPx = (swapped ? content.pageHeight : content.pageWidth) * zoom;
  const pageHPx = (swapped ? content.pageWidth : content.pageHeight) * zoom;

  return html`
    <div class="text-layer" part="text-layer" data-rotation=${rotation}>
      ${content.spans.map((span) => {
        const rect = transformNormalizedRect(span.rect, rotation);
        const targetW = rect.width * pageWPx;
        const targetH = rect.height * pageHPx;
        const textExtentH = swapped ? targetW : targetH;
        const textExtentW = swapped ? targetH : targetW;
        const baseFontPx =
          textExtentH > 0
            ? Math.max(span.fontSize * zoom, textExtentH * 0.85)
            : span.fontSize * zoom;
        const fontSize = Math.max(1, baseFontPx);
        const measured = measureTextWidthPx(span.text, fontSize);
        // Compress long runs fully, but avoid stretching a single digit across a wide cell.
        const scaleX = measured > 0 && textExtentW > 0 ? Math.min(4, textExtentW / measured) : 1;
        // The transform scales both glyphs and the hit box. Keep its final width at the target.
        const parts = [
          `left:${(rect.left * 100).toFixed(4)}%`,
          `top:${(rect.top * 100).toFixed(4)}%`,
          `width:${((rect.width * 100) / scaleX).toFixed(6)}%`,
          `height:${(rect.height * 100).toFixed(4)}%`,
          `font-size:${fontSize.toFixed(2)}px`,
          "white-space:pre",
        ];
        if (scaleX !== 1) {
          parts.push(`transform:scaleX(${scaleX})`, "transform-origin:0 0");
        }
        return html`<span style=${parts.join(";")}>${span.text}</span>`;
      })}
    </div>
  `;
}

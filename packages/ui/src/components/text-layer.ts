import type { NormalizedRect, PageInfo, PageTextContent, Rotation, TextSpan } from "@vellum/core";
import { html, nothing, type TemplateResult } from "lit";
import { elementStyle } from "../styles/element-style.js";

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
  page?: PageInfo,
): TemplateResult | typeof nothing {
  // Where the glyphs were drawn, for documents that know it apart from their text boxes (#2878).
  const spans =
    (content as (PageTextContent & { selectionSpans?: TextSpan[] }) | undefined)?.selectionSpans ??
    content?.spans;
  if (!content || !spans || spans.length === 0) {
    return nothing;
  }
  // Lay out text in reading order. Rotate the entire page so native selection and
  // glyph orientation follow the same transform as the bitmap, including partial runs.
  const pageWPx = (page?.width ?? content.pageWidth) * zoom;
  const pageHPx = (page?.height ?? content.pageHeight) * zoom;
  const layerStyle = rotation
    ? {
        width: `${Math.round(pageWPx)}px`,
        height: `${Math.round(pageHPx)}px`,
        inset: "50% auto auto 50%",
        transform: `translate(-50%, -50%) rotate(${rotation}deg)`,
      }
    : {};

  return html`
    <div class="text-layer" part="text-layer" data-rotation=${rotation} ${elementStyle(layerStyle)}>
      ${spans.map((span) => {
        const { rect } = span;
        const textExtentH = rect.height * pageHPx;
        const textExtentW = rect.width * pageWPx;
        const baseFontPx =
          textExtentH > 0
            ? Math.max(span.fontSize * zoom, textExtentH * 0.85)
            : span.fontSize * zoom;
        const fontSize = Math.max(1, baseFontPx);
        const measured = measureTextWidthPx(span.text, fontSize);
        // Compress long runs fully, but avoid stretching a single digit across a wide cell.
        const scaleX = measured > 0 && textExtentW > 0 ? Math.min(4, textExtentW / measured) : 1;
        // The transform scales both glyphs and the hit box. Keep its final width at the target.
        const style = {
          left: `${(rect.left * 100).toFixed(4)}%`,
          top: `${(rect.top * 100).toFixed(4)}%`,
          width: `${((rect.width * 100) / scaleX).toFixed(6)}%`,
          height: `${(rect.height * 100).toFixed(4)}%`,
          "font-size": `${fontSize.toFixed(2)}px`,
          transform: scaleX !== 1 ? `scaleX(${scaleX})` : undefined,
        };
        return html`<span ${elementStyle(style)}>${span.text}</span>`;
      })}
    </div>
  `;
}

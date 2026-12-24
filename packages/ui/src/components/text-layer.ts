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

export function renderTextLayer(
  content: PageTextContent | undefined,
  zoom: number,
  rotation: Rotation,
): TemplateResult | typeof nothing {
  if (!content || content.spans.length === 0) {
    return nothing;
  }

  return html`
    <div class="text-layer" part="text-layer" data-rotation=${rotation}>
      ${content.spans.map((span) => {
        const rect = transformNormalizedRect(span.rect, rotation);
        const fontSize = Math.max(1, span.fontSize * zoom);
        const style = [
          `left:${(rect.left * 100).toFixed(4)}%`,
          `top:${(rect.top * 100).toFixed(4)}%`,
          `width:${(rect.width * 100).toFixed(4)}%`,
          `height:${(rect.height * 100).toFixed(4)}%`,
          `font-size:${fontSize.toFixed(2)}px`,
        ].join(";");
        return html`<span style=${style}>${span.text}</span>`;
      })}
    </div>
  `;
}

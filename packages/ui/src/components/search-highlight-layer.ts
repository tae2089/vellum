import type { Rotation } from "@vellum/core";
import { html, nothing, type TemplateResult } from "lit";
import type { IndexedSearchMatch } from "../controllers/search-controller.js";
import { transformNormalizedRect } from "./text-layer.js";

export function renderSearchHighlightLayer(
  matches: IndexedSearchMatch[],
  activeIndex: number,
  rotation: Rotation,
): TemplateResult | typeof nothing {
  if (matches.length === 0) {
    return nothing;
  }

  return html`
    <div class="search-layer" part="search-layer">
      ${matches.flatMap((match) =>
        match.rects.map((rawRect) => {
          const rect = transformNormalizedRect(rawRect, rotation);
          const isActive = match.globalIndex === activeIndex;
          const style = [
            `left:${(rect.left * 100).toFixed(4)}%`,
            `top:${(rect.top * 100).toFixed(4)}%`,
            `width:${(rect.width * 100).toFixed(4)}%`,
            `height:${(rect.height * 100).toFixed(4)}%`,
          ].join(";");
          return html`<div class="search-hit ${isActive ? "active" : ""}" style=${style}></div>`;
        }),
      )}
    </div>
  `;
}

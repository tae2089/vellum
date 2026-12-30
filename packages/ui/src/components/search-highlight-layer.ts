import type { Rotation } from "@vellum-sdk/core";
import { html, nothing, type TemplateResult } from "lit";
import type { IndexedSearchMatch } from "../controllers/search-controller.js";
import { elementStyle, rectStyle } from "../styles/element-style.js";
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
          return html`<div class="search-hit ${isActive ? "active" : ""}" ${elementStyle(rectStyle(rect))}></div>`;
        }),
      )}
    </div>
  `;
}

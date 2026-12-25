import type { PageLink, Rotation } from "@vellum/core";
import { html, nothing, type TemplateResult } from "lit";
import { rotateNormalizedRect } from "./form-layer.js";

/** Allows `http:`, `https:`, `mailto:`, and `tel:` while blocking unsafe schemes (#554). */
export function isSafeExternalUri(uri: string): boolean {
  const trimmed = uri.trim();
  return /^(?:https?:\/\/|mailto:|tel:)/i.test(trimmed);
}

function linkStyle(link: PageLink, rotation: Rotation): string {
  const { left, top, width, height } = rotateNormalizedRect(link.rect, rotation);
  return [
    `left:${(left * 100).toFixed(4)}%`,
    `top:${(top * 100).toFixed(4)}%`,
    `width:${(width * 100).toFixed(4)}%`,
    `height:${(height * 100).toFixed(4)}%`,
  ].join(";");
}

export function renderLinkLayer(
  links: PageLink[] | undefined,
  rotation: Rotation,
  onGoToPage: (pageNumber: number) => void,
): TemplateResult | typeof nothing {
  if (!links || links.length === 0) {
    return nothing;
  }

  return html`
    <div class="link-layer" part="link-layer">
      ${links.map((link) => {
        if (link.destPageIndex !== null) {
          const destPage = link.destPageIndex;
          return html`
            <button
              type="button"
              class="pdf-link"
              data-dest-page=${destPage}
              aria-label=${`Go to page ${destPage + 1}`}
              style=${linkStyle(link, rotation)}
              @click=${() => onGoToPage(destPage + 1)}
            ></button>
          `;
        }
        if (link.uri && isSafeExternalUri(link.uri)) {
          const isHttp = /^https?:\/\//i.test(link.uri.trim());
          return html`
            <a
              class="pdf-link"
              href=${link.uri}
              target=${isHttp ? "_blank" : nothing}
              rel=${isHttp ? "noopener noreferrer" : nothing}
              aria-label=${link.uri}
              style=${linkStyle(link, rotation)}
            ></a>
          `;
        }
        return nothing;
      })}
    </div>
  `;
}

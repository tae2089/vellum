import {
  isAllowedExternalDomain,
  isSafeExternalUrl,
  type PageLink,
  type Rotation,
} from "@vellum/core";
import { html, nothing, type TemplateResult } from "lit";
import { rotateNormalizedRect } from "./form-layer.js";

/** Allows `http:`, `https:`, `mailto:`, and `tel:` while blocking unsafe schemes (#554, #903). */
export function isSafeExternalUri(uri: string): boolean {
  return isSafeExternalUrl(uri);
}

export interface ExternalLinkClickDetail {
  uri: string;
  pageIndex: number;
}

export interface LinkLayerOptions {
  allowedDomains?: readonly string[];
  /** Optional host handler; returning `false` or preventing default cancels navigation (#973). */
  onExternalLinkClick?: (detail: ExternalLinkClickDetail, event: Event) => boolean | undefined;
}

/** Retain a live policy for clicks that occur between a property change and Lit's next render. */
export function viewerLinkOptions(host: {
  allowedLinkDomains?: readonly string[];
}): LinkLayerOptions {
  return {
    get allowedDomains() {
      return host.allowedLinkDomains;
    },
  };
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

function handleExternalClick(link: PageLink, event: Event, options?: LinkLayerOptions): void {
  const uri = link.uri;
  if (!uri) return;
  if (!isAllowedExternalDomain(uri, options?.allowedDomains)) {
    event.preventDefault();
    return;
  }
  const detail: ExternalLinkClickDetail = { uri, pageIndex: link.pageIndex };
  const target = event.currentTarget;
  if (target && typeof target.dispatchEvent === "function") {
    const custom = new CustomEvent<ExternalLinkClickDetail>("vellum-external-link", {
      detail,
      bubbles: true,
      composed: true,
      cancelable: true,
    });
    if (!target.dispatchEvent(custom)) {
      event.preventDefault();
      return;
    }
  }
  // A host can also change the policy while handling the cancelable event.
  if (
    options?.onExternalLinkClick?.(detail, event) === false ||
    !isAllowedExternalDomain(uri, options?.allowedDomains)
  ) {
    event.preventDefault();
  }
}

export function renderLinkLayer(
  links: PageLink[] | undefined,
  rotation: Rotation,
  onGoToPage: (pageNumber: number) => void,
  options?: LinkLayerOptions,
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
        if (link.uri && isAllowedExternalDomain(link.uri, options?.allowedDomains)) {
          const isHttp = /^https?:\/\//i.test(link.uri.trim());
          return html`
            <a
              class="pdf-link"
              href=${link.uri}
              title=${link.uri}
              target=${isHttp ? "_blank" : nothing}
              rel=${isHttp ? "noopener noreferrer" : nothing}
              aria-label=${link.uri}
              style=${linkStyle(link, rotation)}
              @click=${(e: Event) => handleExternalClick(link, e, options)}
              @auxclick=${(e: MouseEvent) => {
                if (e.button === 1) handleExternalClick(link, e, options);
              }}
            ></a>
          `;
        }
        return nothing;
      })}
    </div>
  `;
}

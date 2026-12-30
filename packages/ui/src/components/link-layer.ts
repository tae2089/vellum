import {
  enMessages,
  isAllowedExternalDomain,
  isSafeExternalUrl,
  type PageLink,
  type Rotation,
  type VellumUiMessages,
} from "@vellum-sdk/core";
import { html, nothing, type TemplateResult } from "lit";
import { elementStyle, rectStyle } from "../styles/element-style.js";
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
  messages?: VellumUiMessages;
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

function linkStyle(link: PageLink, rotation: Rotation) {
  return elementStyle(rectStyle(rotateNormalizedRect(link.rect, rotation)));
}

export function handleExternalClick(
  link: Pick<PageLink, "uri" | "pageIndex">,
  event: Event,
  options?: LinkLayerOptions,
): void {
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

function revealDestination(viewport: HTMLElement, index: number, rect: PageLink["rect"]): void {
  const slot = viewport.querySelector<HTMLElement>(`.page-slot[data-page="${index}"]`);
  if (!viewport.isConnected || !slot) return;
  const page = slot.getBoundingClientRect();
  const view = viewport.getBoundingClientRect();
  viewport.scrollTo({
    behavior: "instant",
    left:
      viewport.scrollLeft +
      page.left -
      view.left +
      page.width * (rect.left + rect.width / 2) -
      viewport.clientWidth / 2,
    top:
      viewport.scrollTop +
      page.top -
      view.top +
      page.height * (rect.top + rect.height / 2) -
      viewport.clientHeight / 2,
  });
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
              aria-label=${
                link.tooltip ||
                (
                  options?.messages?.linkGoToPage ??
                  enMessages.ui.linkGoToPage ??
                  "Go to page {page}"
                ).replace("{page}", String(destPage + 1))
              }
              title=${link.tooltip || nothing}
              ${linkStyle(link, rotation)}
              @click=${(event: MouseEvent) => {
                const viewport =
                  link.destRect &&
                  (event.currentTarget as HTMLElement).closest<HTMLElement>(".viewport");
                onGoToPage(destPage + 1);
                if (viewport && link.destRect) {
                  const rect = rotateNormalizedRect(link.destRect, rotation);
                  requestAnimationFrame(() => revealDestination(viewport, destPage, rect));
                }
              }}
            ></button>
          `;
        }
        if (link.uri && isAllowedExternalDomain(link.uri, options?.allowedDomains)) {
          const isHttp = /^https?:\/\//i.test(link.uri.trim());
          return html`
            <a
              class="pdf-link"
              href=${link.uri}
              title=${link.tooltip || link.uri}
              target=${isHttp ? "_blank" : nothing}
              rel=${isHttp ? "noopener noreferrer" : nothing}
              aria-label=${link.tooltip || link.uri}
              ${linkStyle(link, rotation)}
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

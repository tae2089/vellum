import {
  fallbackGraphemes,
  getMessages,
  type PresenceUser,
  sanitizePresenceColor,
  type VellumLocale,
} from "@vellum-sdk/core";
import { css, html, LitElement } from "lit";
import { customElement, property } from "lit/decorators.js";

const graphemeSegmenter =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

/** Extracts the first cluster using the legacy fallback (#1358). */
export function extractFirstGraphemeFallback(text: string): string {
  return fallbackGraphemes(text).next().value ?? "";
}

/** Returns the uppercased first user-perceived grapheme cluster, or `"?"` when empty (#1358). */
export function getPresenceInitial(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "?";
  const first = graphemeSegmenter
    ? (graphemeSegmenter.segment(trimmed)[Symbol.iterator]().next().value?.segment ??
      extractFirstGraphemeFallback(trimmed))
    : extractFirstGraphemeFallback(trimmed);
  return first.toUpperCase();
}

export function renderPresencePills(users: readonly PresenceUser[]) {
  return users.map((u) => {
    const initial = getPresenceInitial(u.name);
    return html`
      <span
        class="presence-pill"
        data-user-id=${u.userId}
        title="${u.name} (p.${u.pageIndex + 1})"
      >
        <span class="avatar" style="background:${sanitizePresenceColor(u.color)}">${initial}</span>
        <span class="name">${u.name}</span>
        <span class="page-badge">p.${u.pageIndex + 1}</span>
      </span>
    `;
  });
}

@customElement("vellum-presence-bar")
export class VellumPresenceBarElement extends LitElement {
  static styles = css`
    :host {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      font-family: system-ui, -apple-system, sans-serif;
      font-size: 12px;
      color: #e2e8f0;
    }
    .label {
      font-weight: 700;
      color: #94a3b8;
      margin-inline-end: 4px;
    }
    .presence-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 8px 3px 3px;
      border-radius: 999px;
      background: rgba(30, 41, 59, 0.9);
      border: 1px solid #334155;
    }
    .avatar {
      width: 20px;
      height: 20px;
      flex-shrink: 0;
      line-height: 1;
      border-radius: 999px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: #ffffff;
      font-weight: 700;
      font-size: 11px;
    }
    .page-badge {
      padding: 1px 5px;
      border-radius: 999px;
      background: rgba(148, 163, 184, 0.2);
      color: #cbd5e1;
      font-size: 10px;
      font-weight: 600;
    }
  `;

  @property({ type: Array }) users: PresenceUser[] = [];
  @property({ type: String }) locale: VellumLocale = "en";

  render() {
    const label = getMessages(this.locale).ui.activeCollaborators;
    return html`
      <div role="status" aria-label=${label} style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
        <span class="label">${label} (${this.users.length})</span>
        ${renderPresencePills(this.users)}
      </div>
    `;
  }
}

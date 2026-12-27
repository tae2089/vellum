import {
  getMessages,
  type PresenceUser,
  sanitizePresenceColor,
  type VellumLocale,
} from "@vellum/core";
import { css, html, LitElement } from "lit";
import { customElement, property } from "lit/decorators.js";

const graphemeSegmenter =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

const COMBINING_MARK_RE = /^\p{M}$/u;

function isRegionalIndicator(cp: number): boolean {
  return cp >= 0x1f1e6 && cp <= 0x1f1ff;
}

function isClusterExtender(cp: number, ch: string): boolean {
  return (
    COMBINING_MARK_RE.test(ch) ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0xe0100 && cp <= 0xe01ef) ||
    (cp >= 0x1f3fb && cp <= 0x1f3ff)
  );
}

/** Safe Unicode grapheme fallback when `Intl.Segmenter` is unavailable (#1358). */
export function extractFirstGraphemeFallback(text: string): string {
  const cps = Array.from(text);
  if (cps.length === 0) return "";
  let out = cps[0];
  let idx = 1;
  const firstCp = cps[0].codePointAt(0) ?? 0;
  if (idx < cps.length && isRegionalIndicator(firstCp)) {
    const nextCp = cps[idx].codePointAt(0) ?? 0;
    if (isRegionalIndicator(nextCp)) {
      out += cps[idx++];
    }
  }
  while (idx < cps.length) {
    const ch = cps[idx];
    const cp = ch.codePointAt(0) ?? 0;
    if (isClusterExtender(cp, ch)) {
      out += ch;
      idx += 1;
      continue;
    }
    if (cp === 0x200d && idx + 1 < cps.length) {
      out += ch + cps[idx + 1];
      idx += 2;
      continue;
    }
    break;
  }
  return out;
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

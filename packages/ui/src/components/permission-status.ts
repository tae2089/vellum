import {
  type DocumentPermissionStateInput,
  type EffectiveUiPermissions,
  getMessages,
  type PdfPermissionAccessLevel,
  resolvePermissionAccessLevel,
  type VellumLocale,
} from "@vellum-sdk/core";
import { html, nothing, type TemplateResult } from "lit";

export interface PermissionStatusCopy {
  ownerBadge: string;
  ownerTitle: string;
  ownerDesc: string;
  userBadge: string;
  userTitle: string;
  userDesc: string;
  unknownBadge: string;
  unknownTitle: string;
  unknownDesc: string;
  printLabel: string;
  copyLabel: string;
  modifyLabel: string;
  annotateLabel: string;
  allowed: string;
  restricted: string;
  keptRestricted: string;
  advisoryNote: string;
  respectOffNote: string;
}

export function getPermissionStatusCopy(locale: VellumLocale = "en"): PermissionStatusCopy {
  const ui = getMessages(locale).ui;
  return {
    ownerBadge: ui.permOwnerBadge ?? "",
    ownerTitle: ui.permOwnerTitle ?? "",
    ownerDesc: ui.permOwnerDesc ?? "",
    userBadge: ui.permUserBadge ?? "",
    userTitle: ui.permUserTitle ?? "",
    userDesc: ui.permUserDesc ?? "",
    unknownBadge: ui.permUnknownBadge ?? "",
    unknownTitle: ui.permUnknownTitle ?? "",
    unknownDesc: ui.permUnknownDesc ?? "",
    printLabel: ui.permPrintLabel ?? "",
    copyLabel: ui.permCopyLabel ?? "",
    modifyLabel: ui.permModifyLabel ?? "",
    annotateLabel: ui.permAnnotateLabel ?? "",
    allowed: ui.permAllowed ?? "",
    restricted: ui.permRestricted ?? "",
    keptRestricted: ui.permKeptRestricted ?? "",
    advisoryNote: ui.permAdvisoryNote ?? "",
    respectOffNote: ui.permRespectOffNote ?? "",
  };
}

function resolveAccessMeta(level: PdfPermissionAccessLevel, copy: PermissionStatusCopy) {
  switch (level) {
    case "owner":
      return { tone: "ok", badge: copy.ownerBadge, title: copy.ownerTitle, desc: copy.ownerDesc };
    case "user":
      return { tone: "neutral", badge: copy.userBadge, title: copy.userTitle, desc: copy.userDesc };
    case "unknown":
      return {
        tone: "warn",
        badge: copy.unknownBadge,
        title: copy.unknownTitle,
        desc: copy.unknownDesc,
      };
  }
}

function hasRecordedRestriction(doc: DocumentPermissionStateInput): boolean {
  const p = doc.permissions;
  if (!p) return false;
  return p.print === false || p.copy === false || p.modify === false || p.annotate === false;
}

function resolveDisplayFlags(
  doc: DocumentPermissionStateInput,
  accessLevel: PdfPermissionAccessLevel,
  effective?: EffectiveUiPermissions,
): EffectiveUiPermissions {
  if (effective) return effective;
  if (accessLevel === "owner") {
    return { canPrint: true, canCopy: true, canModify: true, canAnnotate: true };
  }
  const p = doc.permissions;
  return {
    canPrint: p?.print !== false,
    canCopy: p?.copy !== false,
    canModify: p?.modify !== false,
    canAnnotate: p?.annotate !== false,
  };
}

function renderItem(
  key: string,
  label: string,
  allowed: boolean,
  unknownRestricted: boolean,
  copy: PermissionStatusCopy,
): TemplateResult {
  const stateLabel = allowed
    ? copy.allowed
    : unknownRestricted
      ? copy.keptRestricted
      : copy.restricted;
  return html`
    <div
      class="permission-item ${allowed ? "allowed" : "restricted"}"
      data-perm-item=${key}
      data-perm-allowed=${allowed ? "true" : "false"}
    >
      <span>${label}</span>
      <span class="permission-item-state">${stateLabel}</span>
    </div>
  `;
}

function positionPopover(event: Event): void {
  const details = event.currentTarget as HTMLDetailsElement | null;
  if (!details?.open) return;
  const summary = details.querySelector("summary");
  const popover = details.querySelector<HTMLElement>(".permission-popover");
  if (!summary || !popover || typeof summary.getBoundingClientRect !== "function") return;
  const rect = summary.getBoundingClientRect();
  const popRect =
    typeof popover.getBoundingClientRect === "function" ? popover.getBoundingClientRect() : null;
  const popW = popRect && popRect.width > 0 ? popRect.width : 304;
  const popH = popRect && popRect.height > 0 ? popRect.height : 220;
  const viewW = globalThis.innerWidth ?? 1024;
  const viewH = globalThis.innerHeight ?? 768;
  const left = Math.max(8, Math.min(rect.left, Math.max(8, viewW - popW - 8)));
  const fitsBelow = rect.bottom + 2 + popH <= viewH - 8;
  const top = fitsBelow || rect.top - popH - 2 < 8 ? rect.bottom + 2 : rect.top - popH - 2;
  popover.style.left = `${Math.round(left)}px`;
  popover.style.top = `${Math.round(Math.max(8, top))}px`;
}

/**
 * Renders the three-state PDF permission badge (`owner` / `user` / `unknown`) and
 * expandable print/copy/modify/annotate summary popover (#1331).
 */
export function renderPermissionBadge(
  doc: DocumentPermissionStateInput | null | undefined,
  effectivePermissions?: EffectiveUiPermissions,
  locale: VellumLocale = "en",
): TemplateResult | typeof nothing {
  const accessLevel = resolvePermissionAccessLevel(doc);
  if (!doc || !accessLevel) return nothing;
  const copy = getPermissionStatusCopy(locale);
  const meta = resolveAccessMeta(accessLevel, copy);
  const flags = resolveDisplayFlags(doc, accessLevel, effectivePermissions);
  const unknownRestricted = accessLevel === "unknown";
  const unblockedWithRestrictions =
    accessLevel !== "owner" &&
    hasRecordedRestriction(doc) &&
    flags.canPrint &&
    flags.canCopy &&
    flags.canModify &&
    flags.canAnnotate;
  const summaryAria = `${meta.badge} (${copy.printLabel}: ${flags.canPrint ? copy.allowed : copy.restricted}, ${copy.copyLabel}: ${flags.canCopy ? copy.allowed : copy.restricted})`;

  return html`
    <details class="permission-menu" data-testid="permission-status-menu" @toggle=${positionPopover}>
      <summary
        class="badge permission-badge ${meta.tone}"
        data-testid="permission-status-badge"
        data-permission-access=${accessLevel}
        data-can-print=${flags.canPrint ? "true" : "false"}
        data-can-copy=${flags.canCopy ? "true" : "false"}
        title=${meta.desc}
        aria-label=${summaryAria}
      >
        ${meta.badge}
      </summary>
      <div
        class="permission-popover"
        role="region"
        aria-label=${meta.title}
        data-testid="permission-status-popover"
        data-permission-access=${accessLevel}
      >
        <div class="permission-popover-title">${meta.title}</div>
        <p class="permission-popover-desc">${meta.desc}</p>
        <div class="permission-grid">
          ${renderItem("print", copy.printLabel, flags.canPrint, unknownRestricted, copy)}
          ${renderItem("copy", copy.copyLabel, flags.canCopy, unknownRestricted, copy)}
          ${renderItem("modify", copy.modifyLabel, flags.canModify, unknownRestricted, copy)}
          ${renderItem("annotate", copy.annotateLabel, flags.canAnnotate, unknownRestricted, copy)}
        </div>
        <div class="permission-note">
          ${unblockedWithRestrictions ? copy.respectOffNote : copy.advisoryNote}
        </div>
      </div>
    </details>
  `;
}

import { getMessages, VellumError, type VellumLocale } from "@vellum-sdk/core";
import { html, nothing } from "lit";
import { dispatchViewerError } from "../controllers/load-failure.js";
import type { WorkspaceTab } from "../controllers/workspace-state.js";
import type { WorkspaceProblem } from "../controllers/workspace-tab-snapshot.js";
import { renderStyledSelect } from "./styled-select.js";

export interface WorkspaceNotice {
  tabId: string;
  /** "kept-copy" is information, not a failure: both versions still exist (#2641). */
  reason: WorkspaceProblem | "kept-copy";
}

function message(locale: VellumLocale, reason: WorkspaceProblem): string {
  const ui = getMessages(locale).ui;
  switch (reason) {
    case "save":
      return ui.workspaceSaveFailed;
    case "source":
      return ui.workspaceSourceFailed;
    case "capture-annotations":
      return ui.workspaceAnnotationsFailed;
    case "restore-annotations":
      return ui.workspaceRestoreIncomplete;
  }
}

export function reportWorkspaceError(
  host: EventTarget,
  locale: VellumLocale,
  reason: WorkspaceProblem,
) {
  const code =
    reason === "save" || reason === "source" ? "PAGE_OPERATION_FAILED" : "ANNOTATION_FAILED";
  const error = new VellumError(code, message(locale, reason));
  dispatchViewerError(host, locale, error);
}

export function renderWorkspaceNotice(
  notice: WorkspaceNotice,
  locale: VellumLocale,
  title: string | undefined,
  dismiss: () => void,
) {
  if (!title) return nothing;
  const { reason } = notice;
  const ui = getMessages(locale).ui;
  return html`
    <div class="workspace-notice" role=${reason === "kept-copy" ? "status" : "alert"} data-reason=${reason}>
      <strong>${title}</strong>
      <span>${reason === "kept-copy" ? ui.workspaceCopyKept : message(locale, reason)}</span>
      <button class="ws-btn" type="button" @click=${dismiss} aria-label=${ui.close}>×</button>
    </div>
  `;
}

export function renderSecondaryTabSelect(
  tabs: ReadonlyArray<WorkspaceTab>,
  secondaryTab: WorkspaceTab | undefined,
  getTitle: (tab: WorkspaceTab) => string,
  ariaLabel: string,
  onSelect: (tabId: string) => void,
) {
  return renderStyledSelect({
    displayLabel: secondaryTab ? getTitle(secondaryTab) : "",
    value: secondaryTab?.id ?? "",
    options: tabs.map((tab) => ({ value: tab.id, label: getTitle(tab) })),
    ariaLabel,
    wrapClass: "workspace-select-wrap",
    onChange: (e: Event) => onSelect((e.target as HTMLSelectElement).value),
  });
}

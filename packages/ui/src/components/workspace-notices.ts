import { getMessages, VellumError, type VellumLocale } from "@vellum/core";
import { html, nothing } from "lit";
import { viewerErrorDetail } from "../controllers/load-failure.js";
import type { WorkspaceProblem } from "../controllers/workspace-tab-snapshot.js";

export interface WorkspaceNotice {
  tabId: string;
  reason: WorkspaceProblem;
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

export function workspaceError(locale: VellumLocale, reason: WorkspaceProblem) {
  const code =
    reason === "save" || reason === "source" ? "PAGE_OPERATION_FAILED" : "ANNOTATION_FAILED";
  const error = new VellumError(code, message(locale, reason));
  return new CustomEvent("viewer-error", {
    bubbles: true,
    composed: true,
    detail: viewerErrorDetail(error),
  });
}

export function renderWorkspaceNotice(
  notice: WorkspaceNotice,
  locale: VellumLocale,
  title: string | undefined,
  dismiss: () => void,
) {
  if (!title) return nothing;
  return html`
    <div class="workspace-notice" role="alert" data-reason=${notice.reason}>
      <strong>${title}</strong>
      <span>${message(locale, notice.reason)}</span>
      <button class="ws-btn" type="button" @click=${dismiss} aria-label=${getMessages(locale).ui.close}>×</button>
    </div>
  `;
}

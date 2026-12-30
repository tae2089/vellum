import type {
  FormBuilderController,
  FormFieldDraft,
  VellumUiMessages,
  XfaFieldItem,
} from "@vellum-sdk/core";
import { requestActionConfirmation } from "./action-confirmation.js";
import { formatFieldTypeLabel } from "./form-builder-helpers.js";

export type FormBuilderImportApplyResult = ReturnType<FormBuilderController["applyImportPreview"]>;

export interface PendingDialogState {
  controller: AbortController;
  isCurrent: () => boolean;
}

export interface BuilderNotice {
  kind: "error" | "warning" | "info";
  text: string;
}

export interface FormBuilderDialogHost {
  readonly controller: FormBuilderController;
  readonly shadowRoot: ShadowRoot | null;
  readonly isConnected: boolean;
  readonly xfaFields: readonly XfaFieldItem[];
  readonly messages: VellumUiMessages;
  selectedId: string | null;
  layoutWarning: string | null;
  importNotice: BuilderNotice | null;
  pendingDialog: PendingDialogState | null;
  clearOptionsDraft(): void;
  asAnchor(): HTMLElement;
}

export async function runDeleteFieldConfirmation(
  host: FormBuilderDialogHost,
  target: FormFieldDraft,
  trigger: HTMLElement,
): Promise<boolean> {
  const root = host.shadowRoot;
  if (!root || !host.isConnected || host.pendingDialog || host.xfaFields.length > 0) return false;
  const { id: targetId, pageIndex: targetPage, type: targetType, name: targetName } = target;
  const baseRevision = host.controller.getRevision();
  const messagesRef = host.messages;
  const isCurrent = () => {
    if (!host.isConnected || host.xfaFields.length > 0 || host.messages !== messagesRef) {
      return false;
    }
    if (host.selectedId !== targetId || host.controller.getRevision() !== baseRevision) {
      return false;
    }
    const now = host.controller.getField(targetId);
    return (
      now !== undefined &&
      now.pageIndex === targetPage &&
      now.type === targetType &&
      now.name === targetName
    );
  };
  const controller = new AbortController();
  host.pendingDialog = { controller, isCurrent };
  try {
    const approved = await requestActionConfirmation(root, {
      title: messagesRef.deleteFieldConfirmTitle,
      message: messagesRef.deleteFieldConfirmMessage
        .replace("{page}", String(targetPage + 1))
        .replace("{type}", formatFieldTypeLabel(targetType, messagesRef)),
      action: messagesRef.deleteField,
      cancel: messagesRef.cancel,
      escapeHint: messagesRef.a11yDialogEscapeHint,
      trigger,
      signal: controller.signal,
    });
    if (!approved || controller.signal.aborted || host.pendingDialog?.controller !== controller) {
      return false;
    }
    if (!isCurrent()) return false;
    host.pendingDialog = null;
    const removed = host.controller.removeField(targetId);
    if (removed && host.selectedId === targetId) host.selectedId = null;
    return removed;
  } finally {
    if (host.pendingDialog?.controller === controller) host.pendingDialog = null;
  }
}

export async function runImportJsonConfirmation(
  host: FormBuilderDialogHost,
  json: string,
  trigger?: HTMLElement,
  pageCount?: number,
): Promise<FormBuilderImportApplyResult> {
  const preview = host.controller.previewImportJson(json, pageCount);
  const messagesRef = host.messages;
  if (!preview.ok) {
    host.importNotice = {
      kind: "error",
      text: messagesRef.importFormValidationFailedMessage
        .replace("{count}", String(preview.issues.length))
        .replace("{codes}", preview.issueCodes.join(", ")),
    };
    return { applied: false, reason: "validation_failed", drafts: host.controller.listFields() };
  }
  const root = host.shadowRoot;
  if (!root || !host.isConnected || host.pendingDialog || host.xfaFields.length > 0) {
    host.controller.cancelImportPreview(preview);
    return { applied: false, reason: "cancelled", drafts: host.controller.listFields() };
  }
  const anchor =
    trigger ??
    root.querySelector<HTMLElement>('button[data-action="import-json"]') ??
    host.asAnchor();
  const isCurrent = () =>
    host.isConnected &&
    host.xfaFields.length === 0 &&
    host.messages === messagesRef &&
    host.controller.getRevision() === preview.baseRevision;
  const controller = new AbortController();
  host.pendingDialog = { controller, isCurrent };
  try {
    const approved = await requestActionConfirmation(root, {
      title: messagesRef.importFormConfirmTitle,
      message: messagesRef.importFormConfirmMessage
        .replace("{added}", String(preview.counts.added))
        .replace("{changed}", String(preview.counts.changed))
        .replace("{removed}", String(preview.counts.removed))
        .replace("{total}", String(preview.counts.totalIncoming)),
      action: messagesRef.importFormApply,
      cancel: messagesRef.cancel,
      escapeHint: messagesRef.a11yDialogEscapeHint,
      trigger: anchor,
      signal: controller.signal,
    });
    if (!approved || controller.signal.aborted || host.pendingDialog?.controller !== controller) {
      host.controller.cancelImportPreview(preview);
      if (!isCurrent()) {
        host.importNotice = { kind: "warning", text: messagesRef.importFormStaleNotice };
        return { applied: false, reason: "stale_preview", drafts: host.controller.listFields() };
      }
      return { applied: false, reason: "cancelled", drafts: host.controller.listFields() };
    }
    host.pendingDialog = null;
    const result = host.controller.applyImportPreview(preview);
    if (result.applied) {
      host.importNotice = null;
      host.layoutWarning = null;
      host.clearOptionsDraft();
      if (host.selectedId && !result.drafts.some((d) => d.id === host.selectedId)) {
        host.selectedId = null;
      }
    } else if (result.reason === "stale_preview") {
      host.importNotice = { kind: "warning", text: messagesRef.importFormStaleNotice };
    }
    return result;
  } finally {
    if (host.pendingDialog?.controller === controller) host.pendingDialog = null;
  }
}

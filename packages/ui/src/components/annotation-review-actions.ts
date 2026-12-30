import {
  type Annotation,
  type AnnotationPermissionConfig,
  type AnnotationStatus,
  canCreateAnnotation,
  canEditAnnotation,
  enMessages,
  getMessages,
  koMessages,
  type VellumUiMessages,
} from "@vellum-sdk/core";
import type { nothing, TemplateResult } from "lit";
import { renderStyledSelect } from "./styled-select.js";

export type ReviewActionResult = boolean | string | null | undefined;

export type ReviewActionCallback<T extends unknown[]> = (...args: T) => unknown;

export function isReviewKorean(locale?: "en" | "ko", messages?: VellumUiMessages): boolean {
  if (locale) return locale === "ko";
  return Boolean(
    messages?.reviewUnsupportedFormat &&
      messages.reviewUnsupportedFormat === koMessages.ui.reviewUnsupportedFormat,
  );
}

export function formatUnsupportedReviewReason(
  locale?: "en" | "ko",
  messages?: VellumUiMessages,
): string {
  return (
    messages?.reviewUnsupportedFormat ??
    getMessages(locale ?? "en").ui.reviewUnsupportedFormat ??
    enMessages.ui.reviewUnsupportedFormat ??
    ""
  );
}

export function formatReviewActionError(
  kind: "reply" | "status",
  locale?: "en" | "ko",
  messages?: VellumUiMessages,
): string {
  const fallback = getMessages(locale ?? "en").ui;
  if (kind === "reply") {
    return (
      messages?.reviewReplyFailed ??
      fallback.reviewReplyFailed ??
      enMessages.ui.reviewReplyFailed ??
      ""
    );
  }
  return (
    messages?.reviewStatusFailed ??
    fallback.reviewStatusFailed ??
    enMessages.ui.reviewStatusFailed ??
    ""
  );
}

export function isReviewActionSuccess(result: unknown): boolean {
  if (result === false || result === null || result === undefined) return false;
  if (typeof result === "string") return result.trim().length > 0;
  return true;
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    "then" in value &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

function setFeedbackText(el: HTMLElement | null, message: string): void {
  if (!el) return;
  el.textContent = message;
  el.hidden = message.length === 0;
}

function runAction(
  invoke: () => unknown,
  onSuccess: () => void,
  onFailure: (message?: string) => void,
): void {
  const settle = (value: unknown) => {
    if (isReviewActionSuccess(value)) onSuccess();
    else onFailure();
  };
  const fail = (err: unknown) => {
    onFailure(err instanceof Error && err.message ? err.message : undefined);
  };
  try {
    const result = invoke();
    if (isPromiseLike(result)) {
      result.then(settle, fail);
    } else {
      settle(result);
    }
  } catch (err) {
    fail(err);
  }
}

export function handleReviewStatusChange(input: {
  event: Event;
  annot: Annotation;
  previousStatus: AnnotationStatus;
  permissions: AnnotationPermissionConfig;
  readOnly: boolean;
  locale?: "en" | "ko";
  messages: VellumUiMessages;
  onStatusChange: ReviewActionCallback<[string, AnnotationStatus]>;
}): void {
  const select = input.event.target as HTMLSelectElement;
  if (input.readOnly || !canEditAnnotation(input.annot, input.permissions)) {
    select.value = input.previousStatus;
    return;
  }
  const nextStatus = select.value as AnnotationStatus;
  const feedback =
    select.closest(".review-item")?.querySelector<HTMLElement>("[data-status-error]") ?? null;
  setFeedbackText(feedback, "");
  runAction(
    () => input.onStatusChange(input.annot.id, nextStatus),
    () => setFeedbackText(feedback, ""),
    (errMsg) => {
      select.value = input.previousStatus;
      setFeedbackText(
        feedback,
        errMsg ?? formatReviewActionError("status", input.locale, input.messages),
      );
    },
  );
}

export const REVIEW_READONLY_NOTICE_ID = "review-readonly-notice";

export const REVIEW_ERROR_TEXT_STYLE = {
  margin: "4px 0 0",
  "font-size": "11px",
  "line-height": "1.35",
  color: "#b91c1c",
};

export const REVIEW_READONLY_NOTICE_STYLE = {
  margin: "0 0 8px",
  padding: "6px 8px",
  "border-radius": "6px",
  border: "1px solid var(--vellum-border, #cbd5e1)",
  background: "var(--vellum-surface-alt, #f8fafc)",
  color: "var(--vellum-text-muted, #475569)",
  "font-size": "11px",
  "line-height": "1.4",
};

export function resolveReviewReadOnly(input: {
  readOnly?: boolean;
  permissionsReadOnly?: boolean;
  canAnnotate?: boolean;
  mimeType?: string;
  locale?: "en" | "ko";
  messages: VellumUiMessages;
}): { readOnly: boolean; readOnlyReason?: string } {
  const unsupportedFormat = Boolean(input.mimeType && input.mimeType !== "application/pdf");
  const readOnly = Boolean(
    input.readOnly || input.permissionsReadOnly || input.canAnnotate === false || unsupportedFormat,
  );
  if (!readOnly) return { readOnly: false };
  return {
    readOnly: true,
    readOnlyReason: unsupportedFormat
      ? formatUnsupportedReviewReason(input.locale, input.messages)
      : input.messages.readOnlyMode,
  };
}

export function createReviewMutationHandlers<E>(
  emit: (promise: Promise<unknown>) => void,
  annotations: {
    setAnnotationStatus: (engine: E, id: string, status: AnnotationStatus) => Promise<boolean>;
    replyToAnnotation: (engine: E, parentId: string, contents: string) => Promise<string | null>;
  },
  getEngine: () => E,
) {
  return {
    onSetAnnotationStatus: (id: string, status: AnnotationStatus) => {
      const p = annotations.setAnnotationStatus(getEngine(), id, status);
      emit(p);
      return p;
    },
    onSubmitReply: (parentId: string, contents: string) => {
      const p = annotations.replyToAnnotation(getEngine(), parentId, contents);
      emit(p);
      return p;
    },
  };
}

export function handleReviewReplySubmit(input: {
  event: Event;
  annot: Annotation;
  permissions: AnnotationPermissionConfig;
  readOnly: boolean;
  locale?: "en" | "ko";
  messages: VellumUiMessages;
  onSubmitReply: ReviewActionCallback<[string, string]>;
  onReplyDraftChange?: (parentId: string, value: string) => void;
}): void {
  input.event.preventDefault();
  if (input.readOnly || !canCreateAnnotation(input.permissions)) return;
  const form = input.event.currentTarget as HTMLFormElement;
  const inputEl = form.querySelector<HTMLInputElement>(".reply-input");
  const value = inputEl?.value.trim() ?? "";
  if (!value) return;
  const feedback =
    form.closest(".review-item")?.querySelector<HTMLElement>("[data-reply-error]") ?? null;
  setFeedbackText(feedback, "");
  runAction(
    () => input.onSubmitReply(input.annot.id, value),
    () => {
      setFeedbackText(feedback, "");
      input.onReplyDraftChange?.(input.annot.id, "");
      if (inputEl && inputEl.value.trim() === value) {
        inputEl.value = "";
      }
    },
    (errMsg) => {
      setFeedbackText(
        feedback,
        errMsg ?? formatReviewActionError("reply", input.locale, input.messages),
      );
    },
  );
}

function buildReviewStatusOptions(messages: VellumUiMessages, includeAll: boolean) {
  const base = [
    { value: "none", label: messages.statusNone },
    { value: "accepted", label: messages.statusAccepted },
    { value: "rejected", label: messages.statusRejected },
    { value: "completed", label: messages.statusCompleted },
  ];
  return includeAll ? [{ value: "all", label: messages.allStatuses }, ...base] : base;
}

export function renderReviewStatusSelect(input: {
  annot: Annotation;
  currentStatus: AnnotationStatus;
  permissions: AnnotationPermissionConfig;
  readOnly: boolean;
  locale?: "en" | "ko";
  messages: VellumUiMessages;
  disabled: boolean;
  title: string | typeof nothing;
  ariaDescribedby: string | typeof nothing;
  onStatusChange: ReviewActionCallback<[string, AnnotationStatus]>;
}): TemplateResult {
  const options = buildReviewStatusOptions(input.messages, false);
  const displayLabel =
    options.find((o) => o.value === input.currentStatus)?.label ?? input.messages.statusNone;
  return renderStyledSelect({
    displayLabel,
    value: input.currentStatus,
    options,
    ariaLabel: input.messages.reviewStatus,
    wrapClass: "review-select-wrap",
    selectClass: "review-select",
    dataAction: "set-status",
    disabled: input.disabled,
    title: input.title,
    ariaDescribedby: input.ariaDescribedby,
    useLive: true,
    onChange: (e: Event) =>
      handleReviewStatusChange({
        event: e,
        annot: input.annot,
        previousStatus: input.currentStatus,
        permissions: input.permissions,
        readOnly: input.readOnly,
        locale: input.locale,
        messages: input.messages,
        onStatusChange: input.onStatusChange,
      }),
  });
}

export function renderReviewTypeFilter(
  filterType: string,
  types: ReadonlyArray<keyof VellumUiMessages>,
  messages: VellumUiMessages,
  onChange: (value: string) => void,
): TemplateResult {
  const options = [
    { value: "all", label: messages.allTypes },
    ...types.map((type) => ({ value: String(type), label: String(messages[type] ?? type) })),
  ];
  const displayLabel = options.find((o) => o.value === filterType)?.label ?? messages.allTypes;
  return renderStyledSelect({
    displayLabel,
    value: filterType,
    options,
    ariaLabel: messages.allTypes,
    wrapClass: "review-select-wrap",
    selectClass: "review-select",
    dataFilter: "type",
    useLive: true,
    onChange: (e: Event) => onChange((e.target as HTMLSelectElement).value),
  });
}

export function renderReviewStatusFilter(
  filterStatus: string,
  messages: VellumUiMessages,
  onChange: (value: string) => void,
): TemplateResult {
  const options = buildReviewStatusOptions(messages, true);
  const displayLabel = options.find((o) => o.value === filterStatus)?.label ?? messages.allStatuses;
  return renderStyledSelect({
    displayLabel,
    value: filterStatus,
    options,
    ariaLabel: messages.allStatuses,
    wrapClass: "review-select-wrap",
    selectClass: "review-select",
    dataFilter: "status",
    useLive: true,
    onChange: (e: Event) => onChange((e.target as HTMLSelectElement).value),
  });
}

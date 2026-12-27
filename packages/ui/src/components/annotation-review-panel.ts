import {
  type Annotation,
  type AnnotationPermissionConfig,
  type AnnotationStatus,
  canCreateAnnotation,
  canEditAnnotation,
  type VellumUiMessages,
} from "@vellum/core";
import { html, nothing, type TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import { repeat } from "lit/directives/repeat.js";
import type { AnnotationController } from "../controllers/annotation-controller.js";
import { filterAnnotationsList } from "../controllers/annotation-filter.js";
import { elementStyle } from "../styles/element-style.js";

export interface AnnotationReviewPanelProps {
  permissions?: AnnotationPermissionConfig;
  annotations: Annotation[];
  repliesByParent: Map<string, Annotation[]>;
  selectedId: string | null;
  filterType: string;
  filterStatus: string;
  filterAuthor: string;
  /** When true, masks author names with stable session aliases for screen sharing (#935). */
  maskAuthors?: boolean;
  /** Optional precomputed session-wide alias map so filtering never renumbers authors (#1627). */
  authorAliases?: ReadonlyMap<string, string>;
  /** Called when the user toggles alias display inside the comments panel (#1627). */
  onMaskAuthorsChange?: (maskAuthors: boolean) => void;
  messages: VellumUiMessages;
  /** Per-annotation unsent reply drafts preserved across filtering and tab switches (#1513). */
  replyDrafts?: ReadonlyMap<string, string>;
  onReplyDraftChange?: (parentId: string, value: string) => void;
  onFilterTypeChange: (value: string) => void;
  onFilterStatusChange: (value: string) => void;
  onFilterAuthorChange: (value: string) => void;
  onJumpToAnnotation: (annot: Annotation) => void;
  onStatusChange: (id: string, status: AnnotationStatus) => void;
  onSubmitReply: (parentId: string, contents: string) => void;
}

/** Builds a stable per-session alias map for masking annotation authors without mutating source data (#935). */
export function buildAuthorAliasMap(
  annotations: readonly Pick<Annotation, "author">[],
  prefix = "Reviewer",
  existing?: ReadonlyMap<string, string>,
): Map<string, string> {
  const map = new Map<string, string>(existing);
  let nextIdx = map.size + 1;
  for (const a of annotations) {
    const key = (a.author ?? "").trim();
    if (!key || map.has(key)) continue;
    map.set(key, `${prefix} ${nextIdx++}`);
  }
  return map;
}

export function formatDisplayAuthor(
  author: string | null | undefined,
  maskAuthors: boolean,
  aliases: ReadonlyMap<string, string>,
  unknownLabel = "Anonymous",
): string {
  const key = (author ?? "").trim();
  if (!maskAuthors) return key;
  if (!key) return unknownLabel;
  return aliases.get(key) ?? unknownLabel;
}

const REVIEW_TYPES = [
  "note",
  "highlight",
  "underline",
  "strikeOut",
  "freeText",
  "rectangle",
  "ink",
  "stamp",
  "watermark",
  "signature",
  "redact",
  "arrow",
  "cloud",
  "polygon",
  "callout",
] as const;

function annotationPreview(annot: Annotation): string {
  switch (annot.kind.type) {
    case "note":
      return annot.kind.contents;
    case "freeText":
    case "callout":
    case "watermark":
      return annot.kind.text;
    case "stamp":
      return annot.kind.label;
    case "redact":
      return annot.kind.overlayText ?? "";
    default:
      return "";
  }
}

function renderReplyThread(
  replies: Annotation[],
  messages: VellumUiMessages,
  maskAuthors: boolean,
  aliases: ReadonlyMap<string, string>,
  unknownLabel: string,
): TemplateResult {
  if (replies.length === 0) return html`${nothing}`;
  return html`
    <div class="review-replies">
      ${replies.map(
        (reply) => html`
          <div class="review-reply" data-reply-id=${reply.id}>
            <div class="review-reply-meta">
              <strong>${formatDisplayAuthor(reply.author, maskAuthors, aliases, unknownLabel) || messages.note}</strong>
            </div>
            <div class="review-reply-body">${annotationPreview(reply)}</div>
          </div>
        `,
      )}
    </div>
  `;
}

function renderReviewItem(
  annot: Annotation,
  replies: Annotation[],
  props: AnnotationReviewPanelProps,
  aliases: ReadonlyMap<string, string>,
  unknownLabel: string,
): TemplateResult {
  const { messages, selectedId } = props;
  const maskAuthors = Boolean(props.maskAuthors);
  const displayAuthor = formatDisplayAuthor(annot.author, maskAuthors, aliases, unknownLabel);
  const preview = annotationPreview(annot);
  const currentStatus = annot.status ?? "none";
  const permissions = props.permissions ?? {};

  return html`
    <div
      class="review-item ${selectedId === annot.id ? "active" : ""}"
      data-review-id=${annot.id}
    >
      <button
        class="review-item-header"
        data-action="jump-annotation"
        @click=${() => props.onJumpToAnnotation(annot)}
      >
        <span class="review-type-badge">${annot.kind.type}</span>
        <span class="review-page-badge">${messages.page} ${annot.pageIndex + 1}</span>
      </button>
      ${displayAuthor ? html`<div class="review-author">${displayAuthor}</div>` : nothing}
      ${preview ? html`<div class="review-preview">${preview}</div>` : nothing}
      <div class="review-controls">
        <select
          class="review-select"
          data-action="set-status"
          ?disabled=${!canEditAnnotation(annot, permissions)}
          aria-label="status"
          .value=${currentStatus}
          @change=${(e: Event) => {
            const val = (e.target as HTMLSelectElement).value as AnnotationStatus;
            props.onStatusChange(annot.id, val);
          }}
        >
          <option value="none" ?selected=${currentStatus === "none"}>${messages.statusNone}</option>
          <option value="accepted" ?selected=${currentStatus === "accepted"}>${messages.statusAccepted}</option>
          <option value="rejected" ?selected=${currentStatus === "rejected"}>${messages.statusRejected}</option>
          <option value="completed" ?selected=${currentStatus === "completed"}>${messages.statusCompleted}</option>
        </select>
      </div>
      ${renderReplyThread(replies, messages, maskAuthors, aliases, unknownLabel)}
      <form
        class="review-reply-form"
        @submit=${(e: Event) => {
          e.preventDefault();
          if (!canCreateAnnotation(permissions)) return;
          const form = e.currentTarget as HTMLFormElement;
          const input = form.querySelector<HTMLInputElement>(".reply-input");
          const value = input?.value.trim() ?? "";
          if (!value) return;
          props.onSubmitReply(annot.id, value);
          props.onReplyDraftChange?.(annot.id, "");
          if (input) input.value = "";
        }}
      >
        <input
          type="text"
          class="reply-input"
          ?disabled=${!canCreateAnnotation(permissions)}
          data-reply-for=${annot.id}
          placeholder=${messages.replyPlaceholder}
          aria-label=${messages.replyPlaceholder}
          .value=${live(props.replyDrafts?.get(annot.id) ?? "")}
          @input=${(e: Event) => {
            props.onReplyDraftChange?.(annot.id, (e.target as HTMLInputElement).value);
          }}
        />
        <button type="submit" class="tool-btn" data-action="submit-reply" ?disabled=${!canCreateAnnotation(permissions)}>
          ${messages.addReply}
        </button>
      </form>
    </div>
  `;
}

/** Builds sidebar review panel props from viewer shell fields without bloating `viewer-shell.ts` (#1627). */
export function buildShellReviewPanelProps(input: {
  annotations: AnnotationController;
  messages: VellumUiMessages;
  maskAuthors?: boolean;
  authorAliases?: ReadonlyMap<string, string>;
  replyDrafts?: ReadonlyMap<string, string>;
  onReplyDraftChange?: (parentId: string, value: string) => void;
  onReviewFilterTypeChange: (value: string) => void;
  onReviewFilterStatusChange: (value: string) => void;
  onReviewFilterAuthorChange: (value: string) => void;
  onMaskAuthorsChange?: (maskAuthors: boolean) => void;
  onJumpToAnnotation: (annot: Annotation) => void;
  onSetAnnotationStatus: (id: string, status: AnnotationStatus) => void;
  onSubmitReply: (parentId: string, contents: string) => void;
}): Omit<AnnotationReviewPanelProps, "messages"> {
  const { annotations: ctrl, messages } = input;
  const maskAuthors = Boolean(input.maskAuthors);
  const aliasPrefix = messages.aliasReviewer || "Reviewer";
  const unknownLabel = messages.aliasAnonymous || "Anonymous";
  const aliases = input.authorAliases ?? buildAuthorAliasMap(ctrl.annotations, aliasPrefix);
  const filtered = filterAnnotationsList(
    ctrl.annotations,
    ctrl.filterType,
    ctrl.filterStatus,
    ctrl.filterAuthor,
    { maskAuthors, aliases, unknownLabel },
  );
  return {
    permissions: ctrl.permissions,
    annotations: filtered,
    repliesByParent: ctrl.getRepliesMap(),
    selectedId: ctrl.selectedId,
    filterType: ctrl.filterType,
    filterStatus: ctrl.filterStatus,
    filterAuthor: ctrl.filterAuthor,
    maskAuthors,
    authorAliases: aliases,
    onMaskAuthorsChange: input.onMaskAuthorsChange,
    replyDrafts: input.replyDrafts,
    onReplyDraftChange: input.onReplyDraftChange,
    onFilterTypeChange: input.onReviewFilterTypeChange,
    onFilterStatusChange: input.onReviewFilterStatusChange,
    onFilterAuthorChange: input.onReviewFilterAuthorChange,
    onJumpToAnnotation: input.onJumpToAnnotation,
    onStatusChange: input.onSetAnnotationStatus,
    onSubmitReply: input.onSubmitReply,
  };
}

function renderAliasToggle(props: AnnotationReviewPanelProps, maskAuthors: boolean) {
  if (!props.onMaskAuthorsChange) return nothing;
  const { messages } = props;
  const labelStyle = {
    display: "inline-flex",
    "align-items": "center",
    gap: "6px",
    "font-size": "11px",
    color: "var(--vellum-text)",
    cursor: "pointer",
  };
  const hintStyle = {
    margin: "0",
    "font-size": "10.5px",
    "line-height": "1.35",
    color: "var(--vellum-text-muted)",
  };
  return html`
    <label class="review-alias-toggle" ${elementStyle(labelStyle)}>
      <input
        type="checkbox"
        data-action="toggle-mask-authors"
        .checked=${live(maskAuthors)}
        @change=${(e: Event) => {
          props.onMaskAuthorsChange?.((e.target as HTMLInputElement).checked);
        }}
      />
      <span>${messages.maskAuthors}</span>
    </label>
    ${maskAuthors ? html`<p class="review-alias-hint" data-alias-hint ${elementStyle(hintStyle)}>${messages.maskAuthorsHint}</p>` : nothing}
  `;
}

export function renderAnnotationReviewPanel(props: AnnotationReviewPanelProps): TemplateResult {
  const { messages, annotations } = props;
  const maskAuthors = Boolean(props.maskAuthors);
  const aliasPrefix = messages.aliasReviewer || "Reviewer";
  const unknownLabel = messages.aliasAnonymous || "Anonymous";
  const allForAlias = [...annotations, ...[...props.repliesByParent.values()].flat()];
  const aliases = props.authorAliases ?? buildAuthorAliasMap(allForAlias, aliasPrefix);
  const authorPlaceholder = maskAuthors
    ? messages.filterAliasPlaceholder
    : messages.filterAuthorPlaceholder;
  return html`
    <div class="review-panel" data-panel="comments">
      <div class="review-filters">
        ${renderAliasToggle(props, maskAuthors)}
        <select
          class="review-select"
          data-filter="type"
          aria-label=${messages.allTypes}
          .value=${live(props.filterType)}
          @change=${(e: Event) => props.onFilterTypeChange((e.target as HTMLSelectElement).value)}
        >
          <option value="all" ?selected=${props.filterType === "all"}>${messages.allTypes}</option>
          ${REVIEW_TYPES.map((type) => html`<option value=${type} ?selected=${props.filterType === type}>${type}</option>`)}
        </select>
        <select
          class="review-select"
          data-filter="status"
          aria-label=${messages.allStatuses}
          .value=${live(props.filterStatus)}
          @change=${(e: Event) => props.onFilterStatusChange((e.target as HTMLSelectElement).value)}
        >
          <option value="all" ?selected=${props.filterStatus === "all"}>${messages.allStatuses}</option>
          <option value="none" ?selected=${props.filterStatus === "none"}>${messages.statusNone}</option>
          <option value="accepted" ?selected=${props.filterStatus === "accepted"}>${messages.statusAccepted}</option>
          <option value="rejected" ?selected=${props.filterStatus === "rejected"}>${messages.statusRejected}</option>
          <option value="completed" ?selected=${props.filterStatus === "completed"}>${messages.statusCompleted}</option>
        </select>
        <input
          type="text"
          class="review-filter-input"
          data-filter="author"
          placeholder=${authorPlaceholder}
          aria-label=${authorPlaceholder}
          .value=${live(props.filterAuthor)}
          @input=${(e: Event) => props.onFilterAuthorChange((e.target as HTMLInputElement).value)}
        />
      </div>
      ${
        annotations.length === 0
          ? html`<p class="review-empty">${messages.noAnnotations}</p>`
          : html`
              <div class="review-list">
                ${repeat(
                  annotations,
                  (annot) => annot.id,
                  (annot) =>
                    renderReviewItem(
                      annot,
                      props.repliesByParent.get(annot.id) ?? [],
                      props,
                      aliases,
                      unknownLabel,
                    ),
                )}
              </div>
            `
      }
    </div>
  `;
}

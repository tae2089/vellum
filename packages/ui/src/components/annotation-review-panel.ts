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
): Map<string, string> {
  const map = new Map<string, string>();
  let nextIdx = 1;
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
): TemplateResult {
  if (replies.length === 0) return html`${nothing}`;
  return html`
    <div class="review-replies">
      ${replies.map(
        (reply) => html`
          <div class="review-reply" data-reply-id=${reply.id}>
            <div class="review-reply-meta">
              <strong>${formatDisplayAuthor(reply.author, maskAuthors, aliases) || messages.note}</strong>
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
): TemplateResult {
  const { messages, selectedId } = props;
  const maskAuthors = Boolean(props.maskAuthors);
  const displayAuthor = formatDisplayAuthor(annot.author, maskAuthors, aliases);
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
      ${renderReplyThread(replies, messages, maskAuthors, aliases)}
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

export function renderAnnotationReviewPanel(props: AnnotationReviewPanelProps): TemplateResult {
  const { messages, annotations } = props;
  const allForAlias = [...annotations, ...[...props.repliesByParent.values()].flat()];
  const aliases = buildAuthorAliasMap(allForAlias);
  const authorFilterVal = props.maskAuthors ? "" : props.filterAuthor;
  return html`
    <div class="review-panel" data-panel="comments">
      <div class="review-filters">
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
          placeholder=${messages.filterAuthorPlaceholder}
          aria-label=${messages.filterAuthorPlaceholder}
          .value=${live(authorFilterVal)}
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
                    ),
                )}
              </div>
            `
      }
    </div>
  `;
}

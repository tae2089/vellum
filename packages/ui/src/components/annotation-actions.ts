import type { PageInfo, Rotation, VellumUiMessages } from "@vellum/core";
import { html, nothing } from "lit";
import { canDeleteSelected } from "../controllers/annotation-access.js";
import { type AnnotationController, toDisplayRect } from "../controllers/annotation-controller.js";
import type { AnnotationEdits } from "../controllers/annotation-edits.js";
import { elementStyle } from "../styles/element-style.js";
import { renderEditButton } from "./annotation-editor.js";
import { icon } from "./icons.js";

export interface AnnotationActionsProps {
  page: PageInfo;
  rotation: Rotation;
  annotations: AnnotationController;
  edits?: AnnotationEdits;
  messages: VellumUiMessages;
  onDelete?: () => void;
}

/** Opens the comment's own reply field, which is in the panel beside the page. */
function focusReply(event: Event, id: string) {
  const root = (event.currentTarget as HTMLElement).getRootNode() as ShadowRoot;
  root.querySelector<HTMLInputElement>(`[data-reply-for="${CSS.escape(id)}"]`)?.focus();
}

/** Edit, reply and delete, right above the selected annotation. */
export function renderAnnotationActions(props: AnnotationActionsProps) {
  const { page, annotations, messages, onDelete } = props;
  const mark = annotations.annotations.find((a) => a.id === annotations.selectedId);
  if (!mark || mark.pageIndex !== page.pageIndex || !annotations.annotating || !onDelete)
    return nothing;
  const rect = toDisplayRect(mark.rect, props.rotation);
  // Near the top of the page the buttons go below the annotation instead of off the page.
  const below = rect.y < 0.07;
  const place = {
    left: `${Math.min(0.75, Math.max(0, rect.x)) * 100}%`,
    ...(below
      ? { top: `calc(${Math.min(0.9, rect.y + rect.height) * 100}% + 8px)` }
      : { bottom: `calc(${Math.min(1, 1 - rect.y) * 100}% + 8px)` }),
  };
  const stop = (event: Event) => event.stopPropagation();
  return html`
    <div class="annot-actions" role="group" aria-label=${messages[mark.kind.type]} ${elementStyle(place)}
      @pointerdown=${stop} @click=${stop} @auxclick=${stop}>
      ${renderEditButton(props.edits, messages)}
      ${
        annotations.commentsOpen
          ? html`<button type="button" class="icon-btn" data-action="focus-reply" title=${messages.addReply}
              aria-label=${messages.addReply} @click=${(event: Event) => focusReply(event, mark.id)}>${icon("reply")}</button>`
          : nothing
      }
      <button type="button" class="icon-btn danger" data-action="delete" title=${messages.deleteAnnotation}
        aria-label=${messages.deleteAnnotation} ?disabled=${!canDeleteSelected(annotations)}
        @click=${onDelete}>${icon("trash")}</button>
    </div>
  `;
}

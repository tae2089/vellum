import { canCreateAnnotation } from "@vellum-sdk/core";
import { html, nothing, type ReactiveElement } from "lit";
import { shellAccess } from "../controllers/viewer-permissions.js";
import {
  buildShellReviewPanelProps,
  renderAnnotationReviewPanel,
} from "./annotation-review-panel.js";
import {
  annotationToolbarState,
  renderAnnotationToolbar,
  renderRedactionStrip,
  renderToolOptions,
} from "./annotation-toolbar.js";
import { icon } from "./icons.js";
import { renderPhoneBar } from "./phone-bar.js";
import { toolsHubIn } from "./side-panels.js";
import type { ViewerShellProps } from "./viewer-shell.js";

/** Same width as in annotation-chrome-styles. */
const SIDE_BY_SIDE_PX = 900;

type ReviewProps = ReturnType<typeof buildShellReviewPanelProps>;

/** Opens the comment's own reply field. A tool or signature panel may lie over the comments. */
async function focusReply(button: HTMLElement, id: string, props: ViewerShellProps) {
  const root = button.getRootNode() as ShadowRoot;
  const hub = toolsHubIn(button);
  hub?.close();
  props.onCloseSignaturePanel();
  await hub?.updateComplete;
  await (root.host as ReactiveElement).updateComplete;
  root.querySelector<HTMLInputElement>(`[data-reply-for="${CSS.escape(id)}"]`)?.focus();
}

/** The row of a comment is not there while a filter hides it, and read-only rows take no reply. */
function canReply(review: ReviewProps, id: string | null) {
  return (
    !review.readOnly &&
    canCreateAnnotation(review.permissions ?? {}) &&
    review.annotations.some((annotation) => annotation.id === id)
  );
}

/** Edit, reply and delete by the selected annotation follow the same setting as the tools. */
function selectedActions(props: ViewerShellProps, review: ReviewProps | null) {
  const replies = review !== null && canReply(review, props.annotations.selectedId);
  return {
    onDelete: props.onDeleteAnnotation,
    onReply: replies
      ? (button: HTMLElement, id: string) => focusReply(button, id, props)
      : undefined,
  };
}

/** The parts of the shell that belong to annotating. Only a PDF can be annotated. */
export function annotationChrome(props: ViewerShellProps) {
  const { annotations, messages, permissions } = props;
  const isPdf = props.viewerState?.document?.mimeType === "application/pdf";
  const available = isPdf && !props.disabledElements?.includes("annotations");
  const { annotationsSupported } = shellAccess(props);
  const active = available && annotations.annotating;
  const review = active && annotations.commentsOpen ? buildShellReviewPanelProps(props) : null;
  const canSave = isPdf && !props.disabledElements?.includes("save");
  const state = annotationToolbarState(annotations);
  const common = { ...state, permissions, annotationsSupported, messages };
  const setActive = (annotating: boolean, barWidth: number) => {
    annotations.setAnnotating(annotating);
    // In a narrower view the panel would lie over the page, so it opens only on request.
    annotations.commentsOpen = barWidth > SIDE_BY_SIDE_PX;
    props.onSelectTool("select");
  };
  return {
    available,
    active,
    setActive,
    actions: available ? selectedActions(props, review) : undefined,
    phoneBar:
      available || canSave
        ? renderPhoneBar({
            messages,
            canAnnotate: available,
            annotating: active,
            canSave,
            onModeChange: (annotating) => setActive(annotating, 0),
            onSave: props.onSavePdf,
          })
        : nothing,
    menu: available
      ? {
          supported: annotationsSupported,
          canImport: annotationsSupported && state.canEditAll,
          // Exporting only copies, so it needs no right to annotate (#1153).
          canExport: permissions?.canCopy !== false,
          document: annotationsSupported ? props.edits?.document : undefined,
          onAddWatermark: props.onAddWatermark,
          onExportXfdf: props.onExportXfdf,
          onImportXfdfClick: props.onImportXfdfClick,
          onImportXfdfFile: props.onImportXfdfFile,
        }
      : undefined,
    rail: active
      ? renderAnnotationToolbar({
          ...common,
          onSelectTool: props.onSelectTool,
          onToggleComments: (event) => {
            const hub = toolsHubIn(event.currentTarget as HTMLElement);
            const covered = Boolean(hub?.open || props.signaturePanelOpen);
            hub?.close();
            props.onCloseSignaturePanel();
            props.onCommentsOpenChange(covered || !annotations.commentsOpen);
          },
          onUndo: props.onUndo,
          onRedo: props.onRedo,
        })
      : nothing,
    options: active
      ? renderToolOptions({
          ...common,
          onShapePresetChange: (preset) => {
            annotations.shapePreset = preset;
            props.onStampPresetChange(annotations.stampPreset);
          },
          onStampPresetChange: props.onStampPresetChange,
          onCustomStampChange: (patch) => {
            Object.assign(annotations.customStamp, patch);
            props.onStampPresetChange(annotations.stampPreset);
          },
          onNoteTextChange: props.onNoteTextChange,
        })
      : nothing,
    strip: available
      ? renderRedactionStrip({
          ...common,
          redacting: props.redacting,
          onApplyRedactions: props.onApplyRedactions,
        })
      : nothing,
    comments: review
      ? html`<aside class="side-panel comments-panel" part="comments-panel" aria-label=${messages.comments}>
            <div class="side-panel-header">
              <strong>${messages.comments}</strong>
              <button type="button" class="icon-btn" data-action="close-comments" title=${messages.close}
                aria-label=${messages.close} @click=${() => props.onCommentsOpenChange(false)}>${icon("close")}</button>
            </div>
            <div class="side-panel-content">
              ${renderAnnotationReviewPanel({ ...review, messages })}
            </div>
          </aside>`
      : nothing,
  };
}

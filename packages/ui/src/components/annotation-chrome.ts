import { html, nothing } from "lit";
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

/** The parts of the shell that belong to annotating. Only a PDF can be annotated. */
export function annotationChrome(props: ViewerShellProps) {
  const { annotations, messages, permissions } = props;
  const isPdf = props.viewerState?.document?.mimeType === "application/pdf";
  const available = isPdf && !props.disabledElements?.includes("annotations");
  const { annotationsSupported } = shellAccess(props);
  const active = available && annotations.annotating;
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
    phoneBar: available
      ? renderPhoneBar({
          messages,
          annotating: active,
          canSave: !props.disabledElements?.includes("save"),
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
          onStampPresetChange: props.onStampPresetChange,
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
    comments:
      active && annotations.commentsOpen
        ? html`<aside class="side-panel comments-panel" part="comments-panel" aria-label=${messages.comments}>
            <div class="side-panel-header">
              <strong>${messages.comments}</strong>
              <button type="button" class="icon-btn" data-action="close-comments" title=${messages.close}
                aria-label=${messages.close} @click=${() => props.onCommentsOpenChange(false)}>${icon("close")}</button>
            </div>
            <div class="side-panel-content">
              ${renderAnnotationReviewPanel({ ...buildShellReviewPanelProps(props), messages })}
            </div>
          </aside>`
        : nothing,
  };
}

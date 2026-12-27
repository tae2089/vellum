import type { AnnotationHistoryState, VellumUiMessages } from "@vellum/core";
import { html, nothing, type TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import {
  canApplyRedactions,
  canDeleteSelected,
  canEditAllAnnotations,
} from "../controllers/annotation-access.js";
import type { AnnotationController, AnnotationTool } from "../controllers/annotation-controller.js";
import type { AnnotationEdits } from "../controllers/annotation-edits.js";
import { STAMP_PRESETS, type StampPreset } from "../controllers/annotation-presets.js";
import type { AddWatermark } from "../controllers/watermarks.js";
import { renderEditButton } from "./annotation-editor.js";
import { renderAddWatermark } from "./watermark-dialog.js";

export interface AnnotationToolbarProps {
  permissions?: import("@vellum/core").EffectiveUiPermissions;
  edits?: AnnotationEdits;
  tool: AnnotationTool;
  noteText: string;
  stampPreset: StampPreset;
  history: AnnotationHistoryState;
  hasSelection: boolean;
  pendingRedactionCount: number;
  canApplyRedactions?: boolean;
  canEditAll?: boolean;
  redacting: boolean;
  annotationsSupported?: boolean;
  /** Whether the active document format supports XFDF export (e.g. PDF). Defaults to annotationsSupported. */
  xfdfExportSupported?: boolean;
  messages: VellumUiMessages;
  onSelectTool: (tool: AnnotationTool) => void;
  onStampPresetChange: (preset: StampPreset) => void;
  onAddWatermark: AddWatermark;
  onNoteTextChange: (text: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onDelete: () => void;
  onApplyRedactions: () => void;
  onExportXfdf: (trigger: HTMLButtonElement) => void;
  onImportXfdfClick: () => void;
  onImportXfdfFile: (event: Event) => void;
}

export function annotationToolbarState(controller: AnnotationController) {
  const pending = controller.getPendingRedactions();
  return {
    tool: controller.tool,
    noteText: controller.noteText,
    stampPreset: controller.stampPreset,
    history: controller.history,
    hasSelection: canDeleteSelected(controller),
    pendingRedactionCount: pending.length,
    canApplyRedactions: canApplyRedactions(pending, controller.permissions),
    canEditAll: canEditAllAnnotations(controller.permissions),
  };
}

const TOOL_ORDER: AnnotationTool[] = [
  "select",
  "highlight",
  "underline",
  "strikeOut",
  "rectangle",
  "ink",
  "freeText",
  "note",
  "stamp",
  "signature",
  "redact",
];

function toolLabel(tool: AnnotationTool, messages: VellumUiMessages): string {
  switch (tool) {
    case "select":
      return messages.select;
    case "highlight":
      return messages.highlight;
    case "underline":
      return messages.underline;
    case "strikeOut":
      return messages.strikeOut;
    case "rectangle":
      return messages.rectangle;
    case "ink":
      return messages.ink;
    case "freeText":
      return messages.freeText;
    case "note":
      return messages.note;
    case "stamp":
      return messages.stamp;
    case "signature":
      return messages.signature;
    case "redact":
      return messages.redact;
  }
}

function stampLabel(preset: StampPreset, messages: VellumUiMessages): string {
  switch (preset) {
    case "APPROVED":
      return messages.stampApproved;
    case "CONFIDENTIAL":
      return messages.stampConfidential;
    case "DRAFT":
      return messages.stampDraft;
    case "REVIEWED":
      return messages.stampReviewed;
  }
}

export function renderAnnotationToolbar(props: AnnotationToolbarProps): TemplateResult {
  const {
    tool,
    noteText,
    history,
    hasSelection,
    pendingRedactionCount,
    canApplyRedactions = pendingRedactionCount > 0,
    redacting,
    annotationsSupported = true,
    canEditAll = true,
    messages,
  } = props;
  const exportXfdfSupported = props.xfdfExportSupported ?? annotationsSupported;
  const disableGlobalEdits = !annotationsSupported || !canEditAll;
  return html`
    <div class="annotation-toolbar" part="annotation-toolbar" role="toolbar" aria-label="Annotation toolbar">
      <div class="toolbar-group">
        ${TOOL_ORDER.map(
          (item) => html`
            <button
              class="tool-btn ${tool === item ? "active" : ""}"
              data-tool=${item}
              aria-pressed=${tool === item ? "true" : "false"}
              ?disabled=${(!annotationsSupported && item !== "select") || (item === "redact" && props.permissions?.canModify === false)}
              @click=${() => props.onSelectTool(item)}
            >
              ${toolLabel(item, messages)}
            </button>
          `,
        )}
        ${
          tool === "stamp"
            ? html`
                <select
                  class="review-select"
                  data-action="select-stamp-preset"
                  ?disabled=${!annotationsSupported}
                  aria-label=${messages.stamp}
                  .value=${props.stampPreset}
                  @change=${(e: Event) =>
                    props.onStampPresetChange((e.target as HTMLSelectElement).value as StampPreset)}
                >
                  ${STAMP_PRESETS.map(
                    (preset) =>
                      html`<option value=${preset}>${stampLabel(preset, messages)}</option>`,
                  )}
                </select>
              `
            : nothing
        }
        ${renderAddWatermark(props.onAddWatermark, annotationsSupported, props.edits?.document, messages)}
        ${
          tool === "note" || tool === "freeText"
            ? html`
                <input
                  class="note-input"
                  ?disabled=${!annotationsSupported}
                  type="text"
                  .value=${live(noteText)}
                  placeholder=${tool === "freeText" ? messages.freeTextPlaceholder : messages.notePlaceholder}
                  aria-label=${tool === "freeText" ? messages.freeText : messages.note}
                  @input=${(e: Event) =>
                    props.onNoteTextChange((e.target as HTMLInputElement).value)}
                />
              `
            : nothing
        }
      </div>

      <div class="toolbar-group">
        <button
          class="danger-btn"
          data-action="apply-redactions"
          aria-busy=${redacting ? "true" : "false"}
          ?disabled=${!annotationsSupported || props.permissions?.canModify === false || !canApplyRedactions || redacting}
          @click=${props.onApplyRedactions}
        >
          ${redacting ? messages.redacting : messages.applyRedactions}
        </button>
        <button data-action="undo" ?disabled=${disableGlobalEdits || !history.canUndo} @click=${props.onUndo}>
          ${messages.undo}
        </button>
        <button data-action="redo" ?disabled=${disableGlobalEdits || !history.canRedo} @click=${props.onRedo}>
          ${messages.redo}
        </button>
        ${renderEditButton(annotationsSupported ? props.edits : undefined, messages)}
        <button data-action="delete" ?disabled=${!annotationsSupported || !hasSelection} @click=${props.onDelete}>
          ${messages.deleteAnnotation}
        </button>
        <button data-action="export-xfdf" ?disabled=${!exportXfdfSupported || props.permissions?.canCopy === false} @click=${(event: MouseEvent) => props.onExportXfdf(event.currentTarget as HTMLButtonElement)}>
          ${messages.exportXfdf}
        </button>
        <button data-action="import-xfdf" ?disabled=${disableGlobalEdits} @click=${props.onImportXfdfClick}>
          ${messages.importXfdf}
        </button>
        <input
          id="xfdf-picker"
          type="file"
          accept=".xfdf,.xml"
          ?disabled=${disableGlobalEdits}
          @change=${props.onImportXfdfFile}
        />
      </div>
    </div>
  `;
}

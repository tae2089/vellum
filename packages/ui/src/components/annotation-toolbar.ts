import type { AnnotationHistoryState, VellumUiMessages } from "@vellum/core";
import { html, nothing, type TemplateResult } from "lit";
import type { AnnotationTool } from "../controllers/annotation-controller.js";
import { STAMP_PRESETS, type StampPreset } from "../controllers/annotation-presets.js";

export interface AnnotationToolbarProps {
  tool: AnnotationTool;
  noteText: string;
  stampPreset: StampPreset;
  history: AnnotationHistoryState;
  hasSelection: boolean;
  pendingRedactionCount: number;
  redacting: boolean;
  annotationsSupported?: boolean;
  messages: VellumUiMessages;
  onSelectTool: (tool: AnnotationTool) => void;
  onStampPresetChange: (preset: StampPreset) => void;
  onAddWatermark: () => void;
  onNoteTextChange: (text: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onDelete: () => void;
  onApplyRedactions: () => void;
  onExportXfdf: () => void;
  onImportXfdfClick: () => void;
  onImportXfdfFile: (event: Event) => void;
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
    redacting,
    annotationsSupported = true,
    messages,
  } = props;
  return html`
    <div class="annotation-toolbar" part="annotation-toolbar" role="toolbar" aria-label="Annotation toolbar">
      <div class="toolbar-group">
        ${TOOL_ORDER.map(
          (item) => html`
            <button
              class="tool-btn ${tool === item ? "active" : ""}"
              data-tool=${item}
              aria-pressed=${tool === item ? "true" : "false"}
              ?disabled=${!annotationsSupported && item !== "select"}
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
        <button
          data-action="add-watermark"
          ?disabled=${!annotationsSupported}
          @click=${props.onAddWatermark}
        >
          ${messages.watermark}
        </button>
        ${
          tool === "note" || tool === "freeText"
            ? html`
                <input
                  class="note-input"
                  type="text"
                  .value=${noteText}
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
          ?disabled=${!annotationsSupported || pendingRedactionCount === 0 || redacting}
          @click=${props.onApplyRedactions}
        >
          ${redacting ? messages.redacting : messages.applyRedactions}
        </button>
        <button data-action="undo" ?disabled=${!annotationsSupported || !history.canUndo} @click=${props.onUndo}>
          ${messages.undo}
        </button>
        <button data-action="redo" ?disabled=${!annotationsSupported || !history.canRedo} @click=${props.onRedo}>
          ${messages.redo}
        </button>
        <button data-action="delete" ?disabled=${!annotationsSupported || !hasSelection} @click=${props.onDelete}>
          ${messages.deleteAnnotation}
        </button>
        <button data-action="export-xfdf" @click=${props.onExportXfdf}>
          ${messages.exportXfdf}
        </button>
        <button data-action="import-xfdf" ?disabled=${!annotationsSupported} @click=${props.onImportXfdfClick}>
          ${messages.importXfdf}
        </button>
        <input
          id="xfdf-picker"
          type="file"
          accept=".xfdf,.xml"
          @change=${props.onImportXfdfFile}
        />
      </div>
    </div>
  `;
}

import type { AnnotationHistoryState, VellumUiMessages } from "@vellum/core";
import { html, nothing, type TemplateResult } from "lit";
import type { AnnotationTool } from "../controllers/annotation-controller.js";

export interface AnnotationToolbarProps {
  tool: AnnotationTool;
  noteText: string;
  history: AnnotationHistoryState;
  hasSelection: boolean;
  pendingRedactionCount: number;
  redacting: boolean;
  messages: VellumUiMessages;
  onSelectTool: (tool: AnnotationTool) => void;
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
  "rectangle",
  "ink",
  "note",
  "signature",
  "redact",
];

function toolLabel(tool: AnnotationTool, messages: VellumUiMessages): string {
  switch (tool) {
    case "select":
      return messages.select;
    case "highlight":
      return messages.highlight;
    case "rectangle":
      return messages.rectangle;
    case "ink":
      return messages.ink;
    case "note":
      return messages.note;
    case "signature":
      return messages.signature;
    case "redact":
      return messages.redact;
  }
}

export function renderAnnotationToolbar(props: AnnotationToolbarProps): TemplateResult {
  const { tool, noteText, history, hasSelection, pendingRedactionCount, redacting, messages } =
    props;
  return html`
    <div class="annotation-toolbar" part="annotation-toolbar" role="toolbar" aria-label="Annotation toolbar">
      <div class="toolbar-group">
        ${TOOL_ORDER.map(
          (item) => html`
            <button
              class="tool-btn ${tool === item ? "active" : ""}"
              data-tool=${item}
              aria-pressed=${tool === item ? "true" : "false"}
              @click=${() => props.onSelectTool(item)}
            >
              ${toolLabel(item, messages)}
            </button>
          `,
        )}
        ${
          tool === "note"
            ? html`
                <input
                  class="note-input"
                  type="text"
                  .value=${noteText}
                  placeholder=${messages.notePlaceholder}
                  aria-label=${messages.note}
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
          ?disabled=${pendingRedactionCount === 0 || redacting}
          @click=${props.onApplyRedactions}
        >
          ${redacting ? messages.redacting : messages.applyRedactions}
        </button>
        <button data-action="undo" ?disabled=${!history.canUndo} @click=${props.onUndo}>
          ${messages.undo}
        </button>
        <button data-action="redo" ?disabled=${!history.canRedo} @click=${props.onRedo}>
          ${messages.redo}
        </button>
        <button data-action="delete" ?disabled=${!hasSelection} @click=${props.onDelete}>
          ${messages.deleteAnnotation}
        </button>
        <button data-action="export-xfdf" @click=${props.onExportXfdf}>
          ${messages.exportXfdf}
        </button>
        <button data-action="import-xfdf" @click=${props.onImportXfdfClick}>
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

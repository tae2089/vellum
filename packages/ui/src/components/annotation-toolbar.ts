import type { AnnotationHistoryState, VellumUiMessages } from "@vellum-sdk/core";
import { html, nothing, type TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import {
  canApplyRedactions,
  canDeleteSelected,
  canEditAllAnnotations,
} from "../controllers/annotation-access.js";
import type { AnnotationController, AnnotationTool } from "../controllers/annotation-controller.js";
import { STAMP_PRESETS, type StampPreset } from "../controllers/annotation-presets.js";
import { byKeyboard, focusForTool, focusPage } from "./annotation-keyboard.js";
import { icon } from "./icons.js";

export interface AnnotationToolbarProps {
  permissions?: import("@vellum-sdk/core").EffectiveUiPermissions;
  tool: AnnotationTool;
  history: AnnotationHistoryState;
  canEditAll?: boolean;
  annotationsSupported?: boolean;
  commentsOpen: boolean;
  messages: VellumUiMessages;
  onSelectTool: (tool: AnnotationTool) => void;
  onToggleComments: (event: Event) => void;
  onUndo: () => void;
  onRedo: () => void;
}

export interface ToolOptionsProps {
  tool: AnnotationTool;
  noteText: string;
  stampPreset: StampPreset;
  annotationsSupported?: boolean;
  messages: VellumUiMessages;
  onStampPresetChange: (preset: StampPreset) => void;
  onNoteTextChange: (text: string) => void;
}

export interface RedactionStripProps {
  permissions?: import("@vellum-sdk/core").EffectiveUiPermissions;
  pendingRedactionCount: number;
  canApplyRedactions?: boolean;
  annotationsSupported?: boolean;
  redacting: boolean;
  messages: VellumUiMessages;
  onApplyRedactions: () => void;
}

export function annotationToolbarState(controller: AnnotationController) {
  const pending = controller.getPendingRedactions();
  return {
    tool: controller.tool,
    noteText: controller.noteText,
    stampPreset: controller.stampPreset,
    history: controller.history,
    commentsOpen: controller.commentsOpen,
    hasSelection: canDeleteSelected(controller),
    pendingRedactionCount: pending.length,
    canApplyRedactions: canApplyRedactions(pending, controller.permissions),
    canEditAll: canEditAllAnnotations(controller.permissions),
  };
}

const TOOL_GROUPS: AnnotationTool[][] = [
  ["select"],
  ["highlight", "underline", "strikeOut"],
  ["rectangle", "ink", "freeText", "note"],
  ["stamp", "signature", "redact"],
];

function stampLabel(preset: StampPreset, messages: VellumUiMessages): string {
  if (preset === "APPROVED") return messages.stampApproved;
  if (preset === "CONFIDENTIAL") return messages.stampConfidential;
  return preset === "DRAFT" ? messages.stampDraft : messages.stampReviewed;
}

function iconButton(
  action: "undo" | "redo",
  label: string,
  disabled: boolean,
  onClick: () => void,
) {
  return html`<button type="button" class="icon-btn" data-action=${action} title=${label} aria-label=${label} ?disabled=${disabled} @click=${onClick}>${icon(action)}</button>`;
}

/** The tools beside the page in annotate mode, each with its name. */
export function renderAnnotationToolbar(props: AnnotationToolbarProps): TemplateResult {
  const { tool, history, annotationsSupported = true, canEditAll = true, messages } = props;
  const locked = !annotationsSupported || !canEditAll;
  const button = (item: AnnotationTool) => html`
    <button
      type="button"
      class="tool-btn ${tool === item ? "active" : ""} ${item === "redact" ? "danger" : ""}"
      data-tool=${item}
      aria-pressed=${tool === item ? "true" : "false"}
      ?disabled=${(!annotationsSupported && item !== "select") || (item === "redact" && props.permissions?.canModify === false)}
      @click=${(event: MouseEvent) => {
        const root = byKeyboard(event);
        props.onSelectTool(item);
        if (root) void focusForTool(root, item);
      }}
    >${icon(item)}<span>${messages[item]}</span></button>
  `;
  return html`
    <div class="annotation-toolbar" part="annotation-toolbar" role="toolbar" aria-orientation="vertical"
      aria-label=${messages.annotationTools ?? "Annotation tools"}>
      ${TOOL_GROUPS.map((group) => html`<div class="tool-group">${group.map(button)}</div>`)}
      <div class="tool-group tool-end">
        <button type="button" class="tool-btn ${props.commentsOpen ? "active" : ""}" data-action="toggle-comments"
          aria-expanded=${props.commentsOpen ? "true" : "false"} @click=${props.onToggleComments}
        >${icon("comments")}<span>${messages.comments}</span></button>
        <div class="tool-history">
          ${iconButton("undo", messages.undo, locked || !history.canUndo, props.onUndo)}
          ${iconButton("redo", messages.redo, locked || !history.canRedo, props.onRedo)}
        </div>
      </div>
    </div>
  `;
}

/** What the chosen tool still needs before it is used on the page. */
export function renderToolOptions(props: ToolOptionsProps): TemplateResult | typeof nothing {
  const { tool, messages, annotationsSupported = true } = props;
  if (tool === "stamp") {
    return html`
      <div class="tool-options" role="group" aria-label=${messages.stamp}>
        ${STAMP_PRESETS.map(
          (preset) => html`<button type="button" class="stamp-option" data-stamp=${preset}
            aria-pressed=${props.stampPreset === preset ? "true" : "false"}
            ?disabled=${!annotationsSupported}
            @click=${(event: MouseEvent) => {
              const root = byKeyboard(event);
              props.onStampPresetChange(preset);
              if (root) void focusPage(root);
            }}>${stampLabel(preset, messages)}</button>`,
        )}
      </div>
    `;
  }
  if (tool !== "note" && tool !== "freeText") return nothing;
  return html`
    <div class="tool-options">
      <input
        class="note-input"
        ?disabled=${!annotationsSupported}
        type="text"
        .value=${live(props.noteText)}
        placeholder=${tool === "freeText" ? messages.freeTextPlaceholder : messages.notePlaceholder}
        aria-label=${messages[tool]}
        @keydown=${(e: KeyboardEvent) => {
          if (e.key !== "Enter" || e.repeat || e.isComposing || e.keyCode === 229) return;
          e.preventDefault();
          void focusPage((e.currentTarget as Element).getRootNode() as ShadowRoot);
        }}
        @input=${(e: Event) => props.onNoteTextChange((e.target as HTMLInputElement).value)}
      />
    </div>
  `;
}

/** Shown only while marks wait to be applied, because the text is still in the file until then. */
export function renderRedactionStrip(props: RedactionStripProps): TemplateResult | typeof nothing {
  const { pendingRedactionCount: count, redacting, messages, annotationsSupported = true } = props;
  if (count === 0 && !redacting) return nothing;
  const allowed = props.canApplyRedactions ?? count > 0;
  return html`
    <div class="redaction-strip" role="group" aria-label=${messages.applyRedactions}>
      ${icon("warning")}
      <strong>${messages.pendingRedactionTitle.replace("{count}", String(count))}</strong>
      <span>${messages.pendingRedactionMessage}</span>
      <button
        type="button"
        class="danger-fill"
        data-action="apply-redactions"
        aria-busy=${redacting ? "true" : "false"}
        ?disabled=${!annotationsSupported || props.permissions?.canModify === false || !allowed || redacting}
        @click=${props.onApplyRedactions}
      >${redacting ? messages.redacting : messages.applyRedactions}</button>
    </div>
  `;
}

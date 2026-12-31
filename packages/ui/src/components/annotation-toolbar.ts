import {
  type AnnotationHistoryState,
  isSafeAnnotationImageDataUrl,
  type VellumUiMessages,
} from "@vellum-sdk/core";
import { html, nothing, svg, type TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import {
  canApplyRedactions,
  canDeleteSelected,
  canEditAllAnnotations,
} from "../controllers/annotation-access.js";
import type { AnnotationController, AnnotationTool } from "../controllers/annotation-controller.js";
import {
  type CustomStampConfig,
  createDefaultCustomStamp,
  SHAPE_PRESETS,
  type ShapePreset,
  STAMP_PRESETS,
  type StampPreset,
} from "../controllers/annotation-presets.js";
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
  shapePreset?: ShapePreset;
  stampPreset: StampPreset;
  customStamp?: CustomStampConfig;
  annotationsSupported?: boolean;
  messages: VellumUiMessages;
  onShapePresetChange?: (preset: ShapePreset) => void;
  onStampPresetChange: (preset: StampPreset) => void;
  onCustomStampChange?: (patch: Partial<CustomStampConfig>) => void;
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
    shapePreset: controller.shapePreset,
    stampPreset: controller.stampPreset,
    customStamp: controller.customStamp,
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
function parseStampRotationInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === "-") return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(-180, Math.min(180, parsed));
}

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

function readCustomStampImage(
  file: File,
  onLoaded: (patch: Partial<CustomStampConfig>) => void,
): void {
  const reader = new FileReader();
  reader.onload = () => {
    const dataUrl = typeof reader.result === "string" ? reader.result : null;
    if (!dataUrl || !isSafeAnnotationImageDataUrl(dataUrl)) return;
    if (typeof Image === "undefined") {
      onLoaded({ imageDataUrl: dataUrl, imageAspect: 1 });
      return;
    }
    const img = new Image();
    img.onload = () => {
      const aspect = img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : 1;
      onLoaded({ imageDataUrl: dataUrl, imageAspect: aspect });
    };
    img.onerror = () => onLoaded({ imageDataUrl: dataUrl, imageAspect: 1 });
    img.src = dataUrl;
  };
  reader.readAsDataURL(file);
}

function shapeLabel(preset: ShapePreset, messages: VellumUiMessages): string {
  switch (preset) {
    case "rectangle":
      return messages.rectangle;
    case "arrow":
      return messages.arrow;
    case "cloud":
      return messages.cloud;
    case "ellipse":
      return messages.rectangle === "사각형" ? "원" : "Ellipse";
    case "triangle":
      return messages.rectangle === "사각형" ? "삼각형" : "Triangle";
    case "diamond":
      return messages.rectangle === "사각형" ? "마름모" : "Diamond";
  }
}

function shapeIcon(preset: ShapePreset) {
  switch (preset) {
    case "rectangle":
      return svg`<rect x="3" y="5" width="14" height="10" rx="1"/>`;
    case "ellipse":
      return svg`<ellipse cx="10" cy="10" rx="7" ry="5"/>`;
    case "triangle":
      return svg`<polygon points="10,3 17,16 3,16"/>`;
    case "diamond":
      return svg`<polygon points="10,2.5 17.5,10 10,17.5 2.5,10"/>`;
    case "arrow":
      return svg`<path d="M3 16 16 4M11 4h5v5"/>`;
    case "cloud":
      return svg`<path d="M6 15h8.5a3 3 0 0 0 .3-6 4 4 0 0 0-7.7-1A3.2 3.2 0 0 0 6 15Z"/>`;
  }
}

/** What the chosen tool still needs before it is used on the page. */
export function renderToolOptions(props: ToolOptionsProps): TemplateResult | typeof nothing {
  const { tool, messages, annotationsSupported = true } = props;
  if (tool === "rectangle") {
    const active = props.shapePreset ?? "rectangle";
    return html`
      <div class="tool-options" role="group" aria-label=${messages.rectangle}>
        ${SHAPE_PRESETS.map(
          (preset) => html`<button type="button" class="stamp-option" data-shape=${preset}
            aria-pressed=${active === preset ? "true" : "false"}
            ?disabled=${!annotationsSupported}
            @click=${(event: MouseEvent) => {
              const root = byKeyboard(event);
              props.onShapePresetChange?.(preset);
              if (root) void focusPage(root);
            }}>
              <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true">${shapeIcon(preset)}</svg>
              <span>${shapeLabel(preset, messages)}</span>
            </button>`,
        )}
      </div>
    `;
  }
  if (tool === "stamp") {
    const custom = props.customStamp ?? createDefaultCustomStamp();
    const hasCustom = Boolean(custom.text.trim() || custom.imageDataUrl);
    return html`
      <div class="tool-options" role="group" aria-label=${messages.stamp}>
        ${STAMP_PRESETS.map(
          (preset) => html`<button type="button" class="stamp-option" data-stamp=${preset}
            aria-pressed=${!hasCustom && props.stampPreset === preset ? "true" : "false"}
            ?disabled=${!annotationsSupported}
            @click=${(event: MouseEvent) => {
              const root = byKeyboard(event);
              props.onCustomStampChange?.({ text: "", imageDataUrl: null });
              props.onStampPresetChange(preset);
              if (root) void focusPage(root);
            }}>${stampLabel(preset, messages)}</button>`,
        )}
        <input
          type="text"
          class="stamp-custom-input"
          data-stamp-custom-text
          ?disabled=${!annotationsSupported}
          placeholder="Custom text..."
          aria-label="Custom stamp text"
          .value=${live(custom.text)}
          @input=${(e: Event) =>
            props.onCustomStampChange?.({
              text: (e.target as HTMLInputElement).value,
              imageDataUrl: null,
            })}
        />
        <input
          type="color"
          class="stamp-custom-color"
          data-stamp-custom-color
          ?disabled=${!annotationsSupported}
          aria-label="Custom stamp color"
          .value=${custom.colorHex}
          @input=${(e: Event) =>
            props.onCustomStampChange?.({ colorHex: (e.target as HTMLInputElement).value })}
        />
        <label class="stamp-rotation-field" title="Stamp rotation angle">
          <input
            type="number"
            class="stamp-rotation-input"
            data-stamp-rotation
            min="-180"
            max="180"
            step="5"
            aria-label="Stamp rotation degrees"
            ?disabled=${!annotationsSupported}
            .value=${live(String(custom.rotationDeg ?? -6))}
            @input=${(e: Event) => {
              const deg = parseStampRotationInput((e.target as HTMLInputElement).value);
              if (deg !== null) props.onCustomStampChange?.({ rotationDeg: deg });
            }}
            @change=${(e: Event) => {
              const deg = Math.max(
                -180,
                Math.min(180, Number((e.target as HTMLInputElement).value) || 0),
              );
              props.onCustomStampChange?.({ rotationDeg: deg });
            }}
          />
          <span>°</span>
        </label>
        <label class="stamp-option stamp-upload-btn" title="Upload stamp image (PNG/JPG/WebP)">
          <span>Image</span>
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            data-stamp-image-input
            ?disabled=${!annotationsSupported}
            hidden
            @change=${(e: Event) => {
              const input = e.target as HTMLInputElement;
              const file = input.files?.[0];
              if (file) {
                readCustomStampImage(file, (patch) => props.onCustomStampChange?.(patch));
              }
              input.value = "";
            }}
          />
        </label>
        ${
          custom.imageDataUrl
            ? html`<button type="button" class="stamp-option" data-stamp-image-clear
                aria-label="Clear custom stamp image"
                @click=${() => props.onCustomStampChange?.({ imageDataUrl: null })}>×</button>`
            : nothing
        }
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

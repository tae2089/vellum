import type { HwpParaFormat, VellumUiMessages } from "@vellum-sdk/core";
import { html, nothing, type TemplateResult } from "lit";
import {
  applyHwpCharFormatChange,
  applyHwpParaFormatChange,
  getHwpEditState,
  type HwpEditState,
  type HwpEditTool,
  isHwpMimeType,
  resolveViewerFromNode,
  runHwpEditCommand,
  syncHwpDraftFromPageText,
} from "../controllers/hwp-edit-controller.js";
import { shellAccess } from "../controllers/viewer-permissions.js";
import {
  renderExportOptions,
  renderHwpBanners,
  renderImageOptions,
  renderMemoOptions,
  renderTableOptions,
} from "./hwp-edit-insert-export.js";
import { type IconName, icon } from "./icons.js";
import type { ViewerShellProps } from "./viewer-shell.js";

const RAIL_GROUPS: ReadonlyArray<ReadonlyArray<{ tool: HwpEditTool; iconName: IconName }>> = [
  [
    { tool: "text", iconName: "freeText" },
    { tool: "format", iconName: "underline" },
  ],
  [
    { tool: "paragraph", iconName: "continuous" },
    { tool: "table", iconName: "rectangle" },
    { tool: "image", iconName: "file" },
    { tool: "memo", iconName: "note" },
  ],
  [{ tool: "export", iconName: "exportFile" }],
];

const FONT_SIZES = [9, 10, 11, 12, 14, 16, 18, 20, 24];
const LINE_SPACINGS = [120, 140, 160, 180, 200];
const ALIGNS: ReadonlyArray<NonNullable<HwpParaFormat["align"]>> = [
  "left",
  "center",
  "right",
  "justify",
];

function toolLabel(tool: HwpEditTool, messages: VellumUiMessages): string {
  switch (tool) {
    case "text":
      return messages.hwpToolText ?? "Text";
    case "format":
      return messages.hwpToolFormat ?? "Format";
    case "paragraph":
      return messages.hwpToolParagraph ?? "Paragraph";
    case "table":
      return messages.hwpToolTable ?? "Table";
    case "image":
      return messages.hwpToolImage ?? "Image";
    case "memo":
      return messages.hwpToolMemo ?? "Memo";
    case "export":
      return messages.hwpToolExport ?? "Export";
  }
}

function alignLabel(
  align: NonNullable<HwpParaFormat["align"]>,
  messages: VellumUiMessages,
): string {
  switch (align) {
    case "left":
      return messages.hwpAlignLeft ?? "Left";
    case "center":
      return messages.hwpAlignCenter ?? "Center";
    case "right":
      return messages.hwpAlignRight ?? "Right";
    case "justify":
      return messages.hwpAlignJustify ?? "Justify";
  }
}

function rerender(event: Event): void {
  resolveViewerFromNode(event.currentTarget)?.requestUpdate();
}

function renderRail(state: HwpEditState, messages: VellumUiMessages): TemplateResult {
  return html`
    <div class="annotation-toolbar hwp-rail" part="hwp-toolbar" role="toolbar" aria-orientation="vertical"
      aria-label=${messages.hwpEditTools ?? "HWP edit tools"}>
      ${RAIL_GROUPS.map(
        (group, idx) => html`
          <div class="tool-group ${idx === RAIL_GROUPS.length - 1 ? "tool-end" : ""}">
            ${group.map(
              ({ tool, iconName }) => html`
                <button type="button" class="tool-btn ${state.tool === tool ? "active" : ""}"
                  data-hwp-tool=${tool} aria-pressed=${state.tool === tool ? "true" : "false"}
                  @click=${(e: Event) => {
                    state.tool = tool;
                    rerender(e);
                  }}>${icon(iconName)}<span>${toolLabel(tool, messages)}</span></button>
              `,
            )}
          </div>
        `,
      )}
    </div>
  `;
}

function renderTextOptions(state: HwpEditState, messages: VellumUiMessages): TemplateResult {
  const paraLabel = messages.hwpParagraphLabel ?? "Paragraph";
  return html`
    <div class="tool-options hwp-options" role="group" data-hwp-inline-editor
      aria-label=${toolLabel("text", messages)}>
      <span class="hwp-chip">${paraLabel} ${state.paraIndex + 1}</span>
      ${
        state.dirty
          ? html`<span class="hwp-badge-warn" role="status">${messages.hwpUnsavedBadge ?? "Unsaved changes"}</span>`
          : nothing
      }
      <input type="text" class="note-input hwp-inline-input"
        aria-label=${messages.hwpParagraphEditorLabel ?? "Paragraph text"}
        .value=${state.draftText}
        @input=${(e: Event) => {
          state.draftText = (e.target as HTMLInputElement).value;
          state.dirty = state.draftText !== state.committedText;
          rerender(e);
        }} />
      <button type="button" class="text-btn" data-action="hwp-cancel-text" ?disabled=${!state.dirty}
        @click=${(e: Event) => {
          state.draftText = state.committedText;
          state.dirty = false;
          rerender(e);
        }}>${messages.cancel}</button>
      <button type="button" class="text-btn primary-btn" data-action="hwp-apply-text"
        @click=${(e: Event) => {
          const viewer = resolveViewerFromNode(e.currentTarget);
          void runHwpEditCommand(
            viewer,
            state,
            {
              op: "replaceParagraphText",
              sectionIndex: state.sectionIndex,
              paraIndex: state.paraIndex,
              text: state.draftText,
            },
            () => {
              state.committedText = state.draftText;
              state.dirty = false;
            },
            messages,
          );
        }}>${messages.hwpApplyText ?? "Apply Text"}</button>
    </div>
  `;
}

function renderHwpSelect(
  displayLabel: string,
  value: string,
  options: ReadonlyArray<{ value: string; label: string }>,
  ariaLabel: string,
  onChange: (e: Event) => void,
): TemplateResult {
  return html`
    <span class="hwp-select-wrap">
      <span class="hwp-select-label" aria-hidden="true">${displayLabel}</span>
      <svg class="hwp-select-chevron" aria-hidden="true" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4.5 6 7.5 9 4.5"/></svg>
      <select class="hwp-select" aria-label=${ariaLabel} .value=${value} @change=${onChange}>
        ${options.map((opt) => html`<option value=${opt.value} ?selected=${opt.value === value}>${opt.label}</option>`)}
      </select>
    </span>
  `;
}

function renderFormatOptions(state: HwpEditState, messages: VellumUiMessages): TemplateResult {
  return html`
    <div class="tool-options hwp-options" role="group" aria-label=${toolLabel("format", messages)}>
      ${renderHwpSelect(
        `${state.fontSizePt}pt`,
        String(state.fontSizePt),
        FONT_SIZES.map((pt) => ({ value: String(pt), label: `${pt}pt` })),
        messages.hwpFontSize ?? "Font size",
        (e: Event) => {
          const size = Number((e.target as HTMLSelectElement).value);
          void applyHwpCharFormatChange(
            resolveViewerFromNode(e.currentTarget),
            state,
            { fontSizePt: size },
            messages,
          );
        },
      )}
      <label class="hwp-color-wrap" title=${messages.hwpTextColor ?? "Text color"}>
        <span>A</span>
        <input type="color" class="hwp-color" aria-label=${messages.hwpTextColor ?? "Text color"} .value=${state.color}
          @change=${(e: Event) => {
            const color = (e.target as HTMLInputElement).value;
            void applyHwpCharFormatChange(
              resolveViewerFromNode(e.currentTarget),
              state,
              { color },
              messages,
            );
          }} />
      </label>
      <span class="hwp-divider" aria-hidden="true"></span>
      <button type="button" class="stamp-option" data-hwp-format="bold" aria-label=${messages.hwpBold ?? "Bold"}
        aria-pressed=${state.bold ? "true" : "false"}
        @click=${(e: Event) => void applyHwpCharFormatChange(resolveViewerFromNode(e.currentTarget), state, { bold: !state.bold }, messages)}><strong>B</strong></button>
      <button type="button" class="stamp-option" data-hwp-format="italic" aria-label=${messages.hwpItalic ?? "Italic"}
        aria-pressed=${state.italic ? "true" : "false"}
        @click=${(e: Event) => void applyHwpCharFormatChange(resolveViewerFromNode(e.currentTarget), state, { italic: !state.italic }, messages)}><em>I</em></button>
      <button type="button" class="stamp-option" data-hwp-format="underline" aria-label=${messages.hwpUnderline ?? "Underline"}
        aria-pressed=${state.underline ? "true" : "false"}
        @click=${(e: Event) => void applyHwpCharFormatChange(resolveViewerFromNode(e.currentTarget), state, { underline: !state.underline }, messages)}><u>U</u></button>
    </div>
  `;
}

function renderParagraphOptions(state: HwpEditState, messages: VellumUiMessages): TemplateResult {
  return html`
    <div class="tool-options hwp-options" role="group" aria-label=${toolLabel("paragraph", messages)}>
      <span class="hwp-chip">${messages.hwpParagraphLabel ?? "Paragraph"} ${state.paraIndex + 1}</span>
      <span class="hwp-divider" aria-hidden="true"></span>
      ${ALIGNS.map(
        (align) => html`
          <button type="button" class="stamp-option hwp-opt-btn" data-hwp-align=${align}
            aria-pressed=${state.align === align ? "true" : "false"}
            @click=${(e: Event) => void applyHwpParaFormatChange(resolveViewerFromNode(e.currentTarget), state, { align }, messages)}>
            ${alignLabel(align, messages)}
          </button>
        `,
      )}
      ${renderHwpSelect(
        `${state.lineSpacing}%`,
        String(state.lineSpacing),
        LINE_SPACINGS.map((v) => ({ value: String(v), label: `${v}%` })),
        messages.hwpLineSpacing ?? "Line spacing",
        (e: Event) => {
          const lineSpacing = Number((e.target as HTMLSelectElement).value);
          void applyHwpParaFormatChange(
            resolveViewerFromNode(e.currentTarget),
            state,
            { lineSpacing },
            messages,
          );
        },
      )}
      <span class="hwp-divider" aria-hidden="true"></span>
      <button type="button" class="text-btn" data-action="hwp-insert-para"
        @click=${(e: Event) => {
          const viewer = resolveViewerFromNode(e.currentTarget);
          void runHwpEditCommand(
            viewer,
            state,
            {
              op: "insertParagraph",
              sectionIndex: state.sectionIndex,
              paraIndex: state.paraIndex + 1,
              text: "",
            },
            undefined,
            messages,
          );
        }}>${messages.hwpInsertParagraph ?? "+Para"}</button>
      <button type="button" class="text-btn danger" data-action="hwp-delete-para"
        @click=${(e: Event) => {
          const viewer = resolveViewerFromNode(e.currentTarget);
          void runHwpEditCommand(
            viewer,
            state,
            {
              op: "deleteParagraph",
              sectionIndex: state.sectionIndex,
              paraIndex: state.paraIndex,
            },
            undefined,
            messages,
          );
        }}>${messages.hwpDeleteParagraph ?? "Delete Para"}</button>
    </div>
  `;
}

function renderInlineEditor(state: HwpEditState, messages: VellumUiMessages): TemplateResult {
  return html`
    <div class="hwp-inline-editor" data-hwp-inline-editor>
      <span class="hwp-chip">${messages.hwpParagraphLabel ?? "Paragraph"} ${state.paraIndex + 1}</span>
      <input type="text" class="note-input hwp-inline-input"
        aria-label=${messages.hwpParagraphEditorLabel ?? "Paragraph text"}
        .value=${state.draftText}
        @input=${(e: Event) => {
          state.draftText = (e.target as HTMLInputElement).value;
          state.dirty = state.draftText !== state.committedText;
          rerender(e);
        }} />
      <button type="button" class="text-btn" ?disabled=${!state.dirty}
        @click=${(e: Event) => {
          state.draftText = state.committedText;
          state.dirty = false;
          rerender(e);
        }}>${messages.cancel}</button>
      <button type="button" class="text-btn primary-btn"
        @click=${(e: Event) => {
          const viewer = resolveViewerFromNode(e.currentTarget);
          void runHwpEditCommand(
            viewer,
            state,
            {
              op: "replaceParagraphText",
              sectionIndex: state.sectionIndex,
              paraIndex: state.paraIndex,
              text: state.draftText,
            },
            () => {
              state.committedText = state.draftText;
              state.dirty = false;
            },
            messages,
          );
        }}>${messages.hwpApplyText ?? "Apply Text"}</button>
    </div>
  `;
}

function renderOptions(
  state: HwpEditState,
  messages: VellumUiMessages,
): TemplateResult | typeof nothing {
  switch (state.tool) {
    case "text":
      return renderTextOptions(state, messages);
    case "format":
      return renderFormatOptions(state, messages);
    case "paragraph":
      return renderParagraphOptions(state, messages);
    case "table":
      return renderTableOptions(state, messages);
    case "image":
      return renderImageOptions(state, messages);
    case "memo":
      return renderMemoOptions(state, messages);
    case "export":
      return renderExportOptions(state, messages);
  }
}

export function hwpEditChrome(props: ViewerShellProps) {
  const doc = props.viewerState?.document ?? null;
  const { readOnly } = shellAccess(props);
  const available =
    isHwpMimeType(doc?.mimeType) && !readOnly && !props.disabledElements?.includes("hwp-edit");
  if (!available) {
    return {
      available: false,
      active: false,
      setActive: () => {},
      rail: nothing,
      options: nothing,
      inlineEditor: nothing,
      banners: nothing,
    };
  }
  const state = getHwpEditState(props.annotations, doc);
  const pageIndex = Math.max(0, (props.viewerState?.currentPage ?? 1) - 1);
  syncHwpDraftFromPageText(state, props.pageTexts?.get(pageIndex)?.fullText ?? "");
  const active = state.editing;
  const showInline = active && (state.tool === "format" || state.tool === "paragraph");
  const setActive = (editing: boolean) => {
    state.editing = editing;
    props.onSelectTool(props.annotations.tool);
  };
  return {
    available,
    active,
    setActive,
    rail: active ? renderRail(state, props.messages) : nothing,
    options: active ? renderOptions(state, props.messages) : nothing,
    inlineEditor: showInline ? renderInlineEditor(state, props.messages) : nothing,
    banners: active ? renderHwpBanners(state, props.messages) : nothing,
  };
}

export function resolveViewerModeSwitch(
  pdfChrome: { available: boolean; active: boolean; setActive: (v: boolean, w: number) => void },
  hwpChrome: ReturnType<typeof hwpEditChrome>,
  messages: VellumUiMessages,
) {
  if (pdfChrome.available) {
    return { annotating: pdfChrome.active, onChange: pdfChrome.setActive };
  }
  if (!hwpChrome.available) return undefined;
  return {
    annotating: hwpChrome.active,
    activeLabel: messages.modeEdit ?? "Edit",
    onChange: (active: boolean) => hwpChrome.setActive(active),
  };
}

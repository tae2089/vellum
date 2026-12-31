import type { HwpParaFormat, VellumUiMessages } from "@vellum-sdk/core";
import { html, nothing, type TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import {
  applyHwpCharFormatChange,
  applyHwpParaFormatChange,
  getHwpEditState,
  type HwpEditState,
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
import { renderHwpMemoStrip } from "./hwp-edit-memo-strip.js";
import { hwpToolLabel, renderHwpRail, renderParagraphSelect } from "./hwp-edit-rail.js";
import { HWP_PARA_DRAG_MIME, setHwpParaDragging } from "./hwp-inplace-drop.js";
import { type IconName, icon } from "./icons.js";
import { renderStyledSelect } from "./styled-select.js";
import type { ViewerShellProps } from "./viewer-shell.js";

const FONT_SIZES = [9, 10, 11, 12, 14, 16, 18, 20, 24];
const LINE_SPACINGS = [120, 140, 160, 180, 200];
const ALIGNS: ReadonlyArray<NonNullable<HwpParaFormat["align"]>> = [
  "left",
  "center",
  "right",
  "justify",
];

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

function alignIcon(align: NonNullable<HwpParaFormat["align"]>): IconName {
  switch (align) {
    case "left":
      return "alignLeft";
    case "center":
      return "alignCenter";
    case "right":
      return "alignRight";
    case "justify":
      return "alignJustify";
  }
}

function renderSyncPill(state: HwpEditState, messages: VellumUiMessages): TemplateResult {
  const syncing = state.syncStatus === "typing" || state.syncStatus === "saving";
  const label = syncing ? (messages.hwpSyncing ?? "Syncing…") : (messages.hwpSynced ?? "Synced");
  return html`
    <span class="hwp-sync-pill" data-hwp-sync-status=${state.syncStatus} role="status">${label}</span>
  `;
}

function renderTextOptions(state: HwpEditState, messages: VellumUiMessages): TemplateResult {
  return html`
    <div class="tool-options hwp-options" role="group" aria-label=${hwpToolLabel("text", messages)}>
      ${renderParagraphSelect(state, messages)}
      <span class="hwp-divider" aria-hidden="true"></span>
      ${renderStyledSelect({
        displayLabel: `${state.fontSizePt}pt`,
        value: String(state.fontSizePt),
        options: FONT_SIZES.map((pt) => ({ value: String(pt), label: `${pt}pt` })),
        ariaLabel: messages.hwpFontSize ?? "Font size",
        onChange: (e: Event) => {
          const size = Number((e.target as HTMLSelectElement).value);
          void applyHwpCharFormatChange(
            resolveViewerFromNode(e.currentTarget),
            state,
            { fontSizePt: size },
            messages,
          );
        },
      })}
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
      ${renderSyncPill(state, messages)}
    </div>
  `;
}

function clampSpacingPt(raw: string): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return 0;
  return Math.max(0, Math.min(200, Math.round(num * 10) / 10));
}

function renderParagraphOptions(state: HwpEditState, messages: VellumUiMessages): TemplateResult {
  const beforeLabel = messages.hwpSpaceBefore ?? "Before";
  const afterLabel = messages.hwpSpaceAfter ?? "After";
  const dropHint = messages.hwpDropParagraphHint ?? "Drag onto page to drop a paragraph";
  return html`
    <div class="tool-options hwp-options" role="group" aria-label=${hwpToolLabel("paragraph", messages)}>
      ${renderParagraphSelect(state, messages)}
      <span class="hwp-divider" aria-hidden="true"></span>
      ${ALIGNS.map((align) => {
        const label = alignLabel(align, messages);
        return html`
          <button type="button" class="stamp-option hwp-opt-btn hwp-align-btn" data-hwp-align=${align}
            aria-label=${label} title=${label}
            aria-pressed=${state.align === align ? "true" : "false"}
            @click=${(e: Event) => void applyHwpParaFormatChange(resolveViewerFromNode(e.currentTarget), state, { align }, messages)}>
            ${icon(alignIcon(align))}
          </button>
        `;
      })}
      ${renderStyledSelect({
        displayLabel: `${state.lineSpacing}%`,
        value: String(state.lineSpacing),
        options: LINE_SPACINGS.map((v) => ({ value: String(v), label: `${v}%` })),
        ariaLabel: messages.hwpLineSpacing ?? "Line spacing",
        onChange: (e: Event) => {
          const lineSpacing = Number((e.target as HTMLSelectElement).value);
          void applyHwpParaFormatChange(
            resolveViewerFromNode(e.currentTarget),
            state,
            { lineSpacing },
            messages,
          );
        },
      })}
      <span class="hwp-divider" aria-hidden="true"></span>
      <label class="hwp-spacing-field" title=${beforeLabel}>
        <span>${beforeLabel}</span>
        <input type="number" class="hwp-spacing-input" data-hwp-space-before
          min="0" max="200" step="2"
          aria-label=${`${beforeLabel} (pt)`}
          .value=${live(String(state.spacingBeforePt))}
          @change=${(e: Event) => {
            const spacingBeforePt = clampSpacingPt((e.target as HTMLInputElement).value);
            void applyHwpParaFormatChange(
              resolveViewerFromNode(e.currentTarget),
              state,
              { spacingBeforePt },
              messages,
            );
          }} />
        <span class="hwp-spacing-unit">pt</span>
      </label>
      <label class="hwp-spacing-field" title=${afterLabel}>
        <span>${afterLabel}</span>
        <input type="number" class="hwp-spacing-input" data-hwp-space-after
          min="0" max="200" step="2"
          aria-label=${`${afterLabel} (pt)`}
          .value=${live(String(state.spacingAfterPt))}
          @change=${(e: Event) => {
            const spacingAfterPt = clampSpacingPt((e.target as HTMLInputElement).value);
            void applyHwpParaFormatChange(
              resolveViewerFromNode(e.currentTarget),
              state,
              { spacingAfterPt },
              messages,
            );
          }} />
        <span class="hwp-spacing-unit">pt</span>
      </label>
      <span class="hwp-divider" aria-hidden="true"></span>
      <button type="button" class="text-btn hwp-drag-para-btn" data-action="hwp-insert-para"
        draggable="true"
        title=${dropHint}
        @dragstart=${(e: DragEvent) => {
          e.dataTransfer?.setData(HWP_PARA_DRAG_MIME, "1");
          if (e.dataTransfer) e.dataTransfer.effectAllowed = "copy";
          setHwpParaDragging(resolveViewerFromNode(e.currentTarget), state, true);
        }}
        @dragend=${(e: DragEvent) => {
          setHwpParaDragging(resolveViewerFromNode(e.currentTarget), state, false);
        }}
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
      ${renderSyncPill(state, messages)}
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
  const inlineEditor =
    active && state.tool === "memo" ? renderHwpMemoStrip(state, props.messages) : nothing;
  const setActive = (editing: boolean) => {
    state.editing = editing;
    props.onSelectTool(props.annotations.tool);
  };
  return {
    available,
    active,
    setActive,
    rail: active ? renderHwpRail(state, props.messages) : nothing,
    options: active ? renderOptions(state, props.messages) : nothing,
    inlineEditor,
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

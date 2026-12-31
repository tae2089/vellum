import type { VellumUiMessages } from "@vellum-sdk/core";
import { html, nothing, type TemplateResult } from "lit";
import { ref } from "lit/directives/ref.js";
import {
  cancelHwpDraftTimer,
  type HwpEditState,
  type HwpEditTool,
  inspectHwpDocument,
  resolveViewerFromNode,
  runHwpEditCommand,
  syncHwpDraftFromSnapshot,
} from "../controllers/hwp-edit-controller.js";
import { type IconName, icon } from "./icons.js";
import { renderStyledSelect } from "./styled-select.js";

const RAIL_GROUPS: ReadonlyArray<ReadonlyArray<{ tool: HwpEditTool; iconName: IconName }>> = [
  [{ tool: "text", iconName: "freeText" }],
  [
    { tool: "paragraph", iconName: "continuous" },
    { tool: "table", iconName: "rectangle" },
    { tool: "image", iconName: "file" },
    { tool: "memo", iconName: "note" },
  ],
  [{ tool: "export", iconName: "exportFile" }],
];

export function hwpToolLabel(tool: HwpEditTool, messages: VellumUiMessages): string {
  switch (tool) {
    case "text":
      return messages.hwpToolText ?? "Text";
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

export function renderParagraphSelect(
  state: HwpEditState,
  messages: VellumUiMessages,
): TemplateResult {
  const paraLabel = messages.hwpParagraphLabel ?? "Paragraph";
  const count = Math.max(1, state.snapshot?.paragraphCount ?? 1, state.paraIndex + 1);
  if (count === 1) return html`<span class="hwp-chip">${paraLabel} 1</span>`;
  return renderStyledSelect({
    displayLabel: `${paraLabel} ${state.paraIndex + 1}`,
    value: String(state.paraIndex),
    options: Array.from({ length: count }, (_, i) => ({
      value: String(i),
      label: `${paraLabel} ${i + 1}`,
    })),
    ariaLabel: paraLabel,
    wrapClass: "hwp-para-select-wrap",
    dataFilter: "hwp-para",
    onChange: (e: Event) => {
      cancelHwpDraftTimer(state);
      state.paraIndex = Number((e.target as HTMLSelectElement).value) || 0;
      state.pendingFocusPara = state.paraIndex;
      syncHwpDraftFromSnapshot(state, true);
      resolveViewerFromNode(e.currentTarget)?.requestUpdate();
    },
  });
}

export function renderHwpRail(state: HwpEditState, messages: VellumUiMessages): TemplateResult {
  return html`
    <div class="annotation-toolbar hwp-rail" part="hwp-toolbar" role="toolbar" aria-orientation="vertical"
      aria-label=${messages.hwpEditTools ?? "HWP edit tools"}
      ${ref((el) => {
        if (!el || state.inspected) return;
        queueMicrotask(() => {
          if (!state.inspected && el.isConnected) {
            void inspectHwpDocument(resolveViewerFromNode(el), state);
          }
        });
      })}>
      ${RAIL_GROUPS.map(
        (group, idx) => html`
          <div class="tool-group ${idx === RAIL_GROUPS.length - 1 ? "tool-end" : ""}">
            ${
              idx === RAIL_GROUPS.length - 1
                ? html`
                    <div class="tool-history">
                      <button type="button" class="icon-btn" data-action="hwp-undo"
                        title=${messages.hwpUndo ?? "Undo"} aria-label=${messages.hwpUndo ?? "Undo"}
                        ?disabled=${!state.snapshot?.canUndo}
                        @click=${(e: Event) => void runHwpEditCommand(resolveViewerFromNode(e.currentTarget), state, { op: "undo" }, undefined, messages)}>${icon("undo")}</button>
                      <button type="button" class="icon-btn" data-action="hwp-redo"
                        title=${messages.hwpRedo ?? "Redo"} aria-label=${messages.hwpRedo ?? "Redo"}
                        ?disabled=${!state.snapshot?.canRedo}
                        @click=${(e: Event) => void runHwpEditCommand(resolveViewerFromNode(e.currentTarget), state, { op: "redo" }, undefined, messages)}>${icon("redo")}</button>
                    </div>
                  `
                : nothing
            }
            ${group.map(
              ({ tool, iconName }) => html`
                <button type="button" class="tool-btn ${state.tool === tool ? "active" : ""}"
                  data-hwp-tool=${tool} aria-pressed=${state.tool === tool ? "true" : "false"}
                  @click=${(e: Event) => {
                    state.tool = tool;
                    resolveViewerFromNode(e.currentTarget)?.requestUpdate();
                  }}>${icon(iconName)}<span>${hwpToolLabel(tool, messages)}</span></button>
              `,
            )}
          </div>
        `,
      )}
    </div>
  `;
}

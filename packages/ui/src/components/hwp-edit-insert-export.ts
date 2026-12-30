import type { VellumUiMessages } from "@vellum-sdk/core";
import { html, nothing, type TemplateResult } from "lit";
import {
  type HwpEditState,
  resolveViewerFromNode,
  runHwpEditCommand,
} from "../controllers/hwp-edit-controller.js";
import { runHwpExportAction } from "../controllers/hwp-export-actions.js";
import { icon } from "./icons.js";

const HWPUNIT_PER_PX = 75;

const EXPORT_FORMATS: ReadonlyArray<{
  id: HwpEditState["exportFormat"];
  label: (m: VellumUiMessages) => string;
}> = [
  { id: "hwp", label: () => "HWP" },
  { id: "hwpx", label: () => "HWPX" },
  { id: "hml", label: () => "HML" },
  { id: "pdf", label: (m) => m.hwpExportPdf ?? "PDF" },
];

function rerender(event: Event): void {
  resolveViewerFromNode(event.currentTarget)?.requestUpdate();
}

export function renderTableOptions(
  state: HwpEditState,
  messages: VellumUiMessages,
): TemplateResult {
  return html`
    <div class="tool-options hwp-options" role="group" aria-label=${messages.hwpToolTable ?? "Table"}>
      <label class="hwp-field">
        <span>${messages.hwpTableRows ?? "Rows"}</span>
        <input type="number" class="hwp-num-input" data-hwp-table-rows min="1" max="50"
          .value=${String(state.tableRows)}
          @input=${(e: Event) => {
            state.tableRows = Math.max(
              1,
              Math.min(50, Number((e.target as HTMLInputElement).value) || 1),
            );
          }} />
      </label>
      <label class="hwp-field">
        <span>${messages.hwpTableCols ?? "Cols"}</span>
        <input type="number" class="hwp-num-input" data-hwp-table-cols min="1" max="20"
          .value=${String(state.tableCols)}
          @input=${(e: Event) => {
            state.tableCols = Math.max(
              1,
              Math.min(20, Number((e.target as HTMLInputElement).value) || 1),
            );
          }} />
      </label>
      <button type="button" class="text-btn primary-btn" data-action="hwp-insert-table"
        @click=${(e: Event) => {
          void runHwpEditCommand(
            resolveViewerFromNode(e.currentTarget),
            state,
            {
              op: "createTable",
              sectionIndex: state.sectionIndex,
              paraIndex: state.paraIndex,
              rows: state.tableRows,
              cols: state.tableCols,
            },
            undefined,
            messages,
          );
        }}>${messages.hwpInsertTable ?? "+Table"}</button>
      <span class="hwp-divider" aria-hidden="true"></span>
      <button type="button" class="text-btn" data-action="hwp-delete-row"
        @click=${(e: Event) => {
          void runHwpEditCommand(
            resolveViewerFromNode(e.currentTarget),
            state,
            {
              op: "deleteTableRow",
              tableIndex: 0,
              rowIndex: 0,
              sectionIndex: state.sectionIndex,
              paraIndex: state.paraIndex,
            },
            undefined,
            messages,
          );
        }}>${messages.hwpDeleteRow ?? "Delete Row"}</button>
      <button type="button" class="text-btn" data-action="hwp-delete-col"
        @click=${(e: Event) => {
          void runHwpEditCommand(
            resolveViewerFromNode(e.currentTarget),
            state,
            {
              op: "deleteTableColumn",
              tableIndex: 0,
              colIndex: 0,
              sectionIndex: state.sectionIndex,
              paraIndex: state.paraIndex,
            },
            undefined,
            messages,
          );
        }}>${messages.hwpDeleteCol ?? "Delete Col"}</button>
    </div>
  `;
}

export function renderImageOptions(
  state: HwpEditState,
  messages: VellumUiMessages,
): TemplateResult {
  const pickImage = (e: Event) => {
    const group = (e.currentTarget as HTMLElement).closest("[data-hwp-image-group]");
    group?.querySelector<HTMLInputElement>('input[type="file"]')?.click();
  };
  const onFile = async (e: Event) => {
    const viewer = resolveViewerFromNode(e.currentTarget);
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    state.imageFileName = file.name;
    state.imageMimeType = file.type || "image/png";
    state.imageBytes = new Uint8Array(await file.arrayBuffer());
    viewer?.requestUpdate();
  };
  return html`
    <div class="tool-options hwp-options" role="group" data-hwp-image-group aria-label=${messages.hwpToolImage ?? "Image"}>
      <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden @change=${(e: Event) => void onFile(e)} />
      <button type="button" class="text-btn" data-action="hwp-pick-image" @click=${pickImage}>
        ${messages.hwpSelectImage ?? "Choose image"}
      </button>
      ${state.imageFileName ? html`<span class="hwp-chip">${state.imageFileName}</span>` : nothing}
      <label class="hwp-field">
        <span>${messages.hwpImageWidth ?? "Width"}</span>
        <input type="number" class="hwp-num-input" min="16" max="1200" .value=${String(state.imageWidth)}
          @input=${(e: Event) => {
            state.imageWidth = Math.max(16, Number((e.target as HTMLInputElement).value) || 320);
          }} />
      </label>
      <label class="hwp-field">
        <span>${messages.hwpImageHeight ?? "Height"}</span>
        <input type="number" class="hwp-num-input" min="16" max="1200" .value=${String(state.imageHeight)}
          @input=${(e: Event) => {
            state.imageHeight = Math.max(16, Number((e.target as HTMLInputElement).value) || 200);
          }} />
      </label>
      <span class="hwp-input-sizer" data-placeholder=${messages.hwpImageAlt ?? "Description"}>
        <input type="text" class="note-input hwp-short-input"
          placeholder=${messages.hwpImageAlt ?? "Description"}
          aria-label=${messages.hwpImageAlt ?? "Description"} .value=${state.imageAlt}
          @input=${(e: Event) => {
            state.imageAlt = (e.target as HTMLInputElement).value;
          }} />
      </span>
      <button type="button" class="text-btn primary-btn" data-action="hwp-insert-image" ?disabled=${!state.imageBytes}
        @click=${(e: Event) => {
          if (!state.imageBytes) return;
          void runHwpEditCommand(
            resolveViewerFromNode(e.currentTarget),
            state,
            {
              op: "insertPicture",
              sectionIndex: state.sectionIndex,
              paraIndex: state.paraIndex,
              bytes: state.imageBytes,
              mimeType: state.imageMimeType,
              width: Math.round(state.imageWidth * HWPUNIT_PER_PX),
              height: Math.round(state.imageHeight * HWPUNIT_PER_PX),
              description: state.imageAlt || undefined,
            },
            undefined,
            messages,
          );
        }}>${messages.hwpInsertImage ?? "Insert image"}</button>
    </div>
  `;
}

export function renderMemoOptions(state: HwpEditState, messages: VellumUiMessages): TemplateResult {
  return html`
    <div class="tool-options hwp-options" role="group" aria-label=${messages.hwpToolMemo ?? "Memo"}>
      <span class="hwp-input-sizer" data-placeholder=${messages.hwpMemoAuthor ?? "Author"}>
        <input type="text" class="note-input hwp-short-input" data-hwp-memo-author
          placeholder=${messages.hwpMemoAuthor ?? "Author"} aria-label=${messages.hwpMemoAuthor ?? "Author"}
          .value=${state.memoAuthor}
          @input=${(e: Event) => {
            state.memoAuthor = (e.target as HTMLInputElement).value;
          }} />
      </span>
      <input type="text" class="note-input" data-hwp-memo-text
        placeholder=${messages.hwpMemoContent ?? "Memo text"} aria-label=${messages.hwpMemoContent ?? "Memo text"}
        .value=${state.memoText}
        @input=${(e: Event) => {
          state.memoText = (e.target as HTMLInputElement).value;
          rerender(e);
        }} />
      <button type="button" class="text-btn primary-btn" data-action="hwp-insert-memo"
        ?disabled=${!state.memoText.trim()}
        @click=${(e: Event) => {
          const text = state.memoText.trim();
          if (!text) {
            state.banners = [
              {
                kind: "warning",
                message: messages.hwpMemoEmptyError ?? "Enter memo text before adding.",
              },
            ];
            rerender(e);
            return;
          }
          const author = state.memoAuthor.trim() || messages.aliasReviewer || "Reviewer";
          void runHwpEditCommand(
            resolveViewerFromNode(e.currentTarget),
            state,
            {
              op: "insertMemo",
              sectionIndex: state.sectionIndex,
              paraIndex: state.paraIndex,
              author,
              text,
            },
            () => {
              state.memoText = "";
              state.banners = [
                { kind: "success", message: messages.hwpMemoAdded ?? "Memo added." },
              ];
            },
            messages,
          );
        }}>${messages.hwpInsertMemo ?? "+Memo"}</button>
    </div>
  `;
}

export function renderExportOptions(
  state: HwpEditState,
  messages: VellumUiMessages,
): TemplateResult {
  const canEncrypt = state.exportFormat === "hwp" || state.exportFormat === "hwpx";
  const clearPasswords = (group: Element | null) => {
    for (const input of group?.querySelectorAll<HTMLInputElement>('input[type="password"]') ?? []) {
      input.value = "";
    }
  };
  return html`
    <div class="tool-options hwp-options" role="group" data-hwp-export-group
      aria-label=${messages.hwpExportFormatLabel ?? "Export"}>
      ${EXPORT_FORMATS.map(
        ({ id, label }) => html`
          <button type="button" class="stamp-option hwp-opt-btn" data-hwp-export-format=${id}
            aria-pressed=${state.exportFormat === id ? "true" : "false"}
            @click=${(e: Event) => {
              state.exportFormat = id;
              clearPasswords((e.currentTarget as HTMLElement).closest("[data-hwp-export-group]"));
              rerender(e);
            }}>${label(messages)}</button>
        `,
      )}
      <span class="hwp-divider" aria-hidden="true"></span>
      <span class="hwp-input-sizer" data-placeholder=${messages.hwpPasswordPlaceholder ?? "Password (optional)"}>
        <input type="password" class="note-input hwp-short-input" name="hwpExportPassword" autocomplete="new-password"
          placeholder=${messages.hwpPasswordPlaceholder ?? "Password (optional)"}
          aria-label=${messages.hwpPasswordPlaceholder ?? "Password (optional)"} ?disabled=${!canEncrypt} />
      </span>
      <span class="hwp-input-sizer" data-placeholder=${messages.hwpPasswordConfirmPlaceholder ?? "Confirm password"}>
        <input type="password" class="note-input hwp-short-input" name="hwpExportConfirm" autocomplete="new-password"
          placeholder=${messages.hwpPasswordConfirmPlaceholder ?? "Confirm password"}
          aria-label=${messages.hwpPasswordConfirmPlaceholder ?? "Confirm password"} ?disabled=${!canEncrypt} />
      </span>
      <button type="button" class="text-btn primary-btn" data-action="hwp-run-export"
        @click=${(e: Event) => {
          const group = (e.currentTarget as HTMLElement).closest("[data-hwp-export-group]");
          const pw =
            group?.querySelector<HTMLInputElement>('input[name="hwpExportPassword"]')?.value ?? "";
          const confirm =
            group?.querySelector<HTMLInputElement>('input[name="hwpExportConfirm"]')?.value ?? "";
          void runHwpExportAction(
            resolveViewerFromNode(e.currentTarget),
            state,
            pw,
            confirm,
            () => clearPasswords(group),
            messages,
          );
        }}>${messages.hwpExportAction ?? "Export"}</button>
    </div>
  `;
}

export function renderHwpBanners(state: HwpEditState, messages: VellumUiMessages) {
  if (state.banners.length === 0) return nothing;
  return html`
    <div class="hwp-banners" data-hwp-banners>
      ${state.banners.map(
        (b, idx) => html`
          <div class="hwp-banner ${b.kind}" role=${b.kind === "error" ? "alert" : "status"}>
            <span>${b.message}</span>
            <button type="button" class="icon-btn" aria-label=${messages.close}
              @click=${(e: Event) => {
                state.banners = state.banners.filter((_, i) => i !== idx);
                rerender(e);
              }}>${icon("close")}</button>
          </div>
        `,
      )}
    </div>
  `;
}

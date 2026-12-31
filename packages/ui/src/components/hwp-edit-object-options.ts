import type { VellumUiMessages } from "@vellum-sdk/core";
import { html, nothing, type TemplateResult } from "lit";
import {
  type HwpEditState,
  resolveViewerFromNode,
  runHwpEditCommand,
} from "../controllers/hwp-edit-controller.js";
import { renderStyledSelect } from "./styled-select.js";

const HWPUNIT_PER_PX = 75;

function rerender(event: Event): void {
  resolveViewerFromNode(event.currentTarget)?.requestUpdate();
}

export function renderTableOptions(
  state: HwpEditState,
  messages: VellumUiMessages,
): TemplateResult {
  const tables = state.snapshot?.tables ?? [];
  const hasTable = tables.length > 0;
  const tableLabel = messages.hwpTableTarget ?? messages.hwpToolTable ?? "Table";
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
      ${
        hasTable
          ? renderStyledSelect({
              displayLabel: `${tableLabel} ${state.tableIndex + 1}`,
              value: String(state.tableIndex),
              options: tables.map((t) => ({
                value: String(t.index),
                label: `${tableLabel} ${t.index + 1}`,
              })),
              ariaLabel: tableLabel,
              dataFilter: "hwp-table",
              onChange: (e: Event) => {
                state.tableIndex = Number((e.target as HTMLSelectElement).value) || 0;
                rerender(e);
              },
            })
          : nothing
      }
      <label class="hwp-field">
        <span>${messages.hwpRowIndex ?? "Row #"}</span>
        <input type="number" class="hwp-num-input" data-hwp-row-index min="1" max="50"
          ?disabled=${!hasTable} .value=${String(state.rowIndex + 1)}
          @input=${(e: Event) => {
            state.rowIndex = Math.max(0, (Number((e.target as HTMLInputElement).value) || 1) - 1);
          }} />
      </label>
      <label class="hwp-field">
        <span>${messages.hwpColIndex ?? "Col #"}</span>
        <input type="number" class="hwp-num-input" data-hwp-col-index min="1" max="20"
          ?disabled=${!hasTable} .value=${String(state.colIndex + 1)}
          @input=${(e: Event) => {
            state.colIndex = Math.max(0, (Number((e.target as HTMLInputElement).value) || 1) - 1);
          }} />
      </label>
      <button type="button" class="text-btn" data-action="hwp-insert-row" ?disabled=${!hasTable}
        @click=${(e: Event) => {
          void runHwpEditCommand(
            resolveViewerFromNode(e.currentTarget),
            state,
            {
              op: "insertTableRow",
              tableIndex: state.tableIndex,
              rowIndex: state.rowIndex,
              below: true,
            },
            undefined,
            messages,
          );
        }}>${messages.hwpInsertRow ?? "+Row"}</button>
      <button type="button" class="text-btn" data-action="hwp-insert-col" ?disabled=${!hasTable}
        @click=${(e: Event) => {
          void runHwpEditCommand(
            resolveViewerFromNode(e.currentTarget),
            state,
            {
              op: "insertTableColumn",
              tableIndex: state.tableIndex,
              colIndex: state.colIndex,
              right: true,
            },
            undefined,
            messages,
          );
        }}>${messages.hwpInsertCol ?? "+Col"}</button>
      <button type="button" class="text-btn" data-action="hwp-delete-row" ?disabled=${!hasTable}
        @click=${(e: Event) => {
          void runHwpEditCommand(
            resolveViewerFromNode(e.currentTarget),
            state,
            { op: "deleteTableRow", tableIndex: state.tableIndex, rowIndex: state.rowIndex },
            undefined,
            messages,
          );
        }}>${messages.hwpDeleteRow ?? "Delete Row"}</button>
      <button type="button" class="text-btn" data-action="hwp-delete-col" ?disabled=${!hasTable}
        @click=${(e: Event) => {
          void runHwpEditCommand(
            resolveViewerFromNode(e.currentTarget),
            state,
            { op: "deleteTableColumn", tableIndex: state.tableIndex, colIndex: state.colIndex },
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
  const pictures = state.snapshot?.pictures ?? [];
  const hasPic = pictures.length > 0;
  const picLabel = messages.hwpPictureTarget ?? messages.hwpToolImage ?? "Image";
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
        <input type="number" class="hwp-num-input" data-hwp-image-width min="16" max="1200" .value=${String(state.imageWidth)}
          @input=${(e: Event) => {
            state.imageWidth = Math.max(16, Number((e.target as HTMLInputElement).value) || 320);
          }} />
      </label>
      <label class="hwp-field">
        <span>${messages.hwpImageHeight ?? "Height"}</span>
        <input type="number" class="hwp-num-input" data-hwp-image-height min="16" max="1200" .value=${String(state.imageHeight)}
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
      ${
        hasPic
          ? html`
              <span class="hwp-divider" aria-hidden="true"></span>
              ${renderStyledSelect({
                displayLabel: `${picLabel} ${state.pictureIndex + 1}`,
                value: String(state.pictureIndex),
                options: pictures.map((p) => ({
                  value: String(p.index),
                  label: `${picLabel} ${p.index + 1}`,
                })),
                ariaLabel: picLabel,
                dataFilter: "hwp-picture",
                onChange: (e: Event) => {
                  const idx = Number((e.target as HTMLSelectElement).value) || 0;
                  state.pictureIndex = idx;
                  const target = pictures[idx];
                  if (target) {
                    state.imageWidth = target.widthPx;
                    state.imageHeight = target.heightPx;
                  }
                  rerender(e);
                },
              })}
              <button type="button" class="text-btn" data-action="hwp-resize-image"
                @click=${(e: Event) => {
                  void runHwpEditCommand(
                    resolveViewerFromNode(e.currentTarget),
                    state,
                    {
                      op: "resizePicture",
                      pictureIndex: state.pictureIndex,
                      width: Math.round(state.imageWidth * HWPUNIT_PER_PX),
                      height: Math.round(state.imageHeight * HWPUNIT_PER_PX),
                    },
                    () => {
                      state.banners = [
                        {
                          kind: "success",
                          message: messages.hwpImageResized ?? "Image resized.",
                        },
                      ];
                    },
                    messages,
                  );
                }}>${messages.hwpResizeImage ?? "Resize"}</button>
              <button type="button" class="text-btn danger" data-action="hwp-delete-image"
                @click=${(e: Event) => {
                  void runHwpEditCommand(
                    resolveViewerFromNode(e.currentTarget),
                    state,
                    { op: "deletePicture", pictureIndex: state.pictureIndex },
                    () => {
                      state.banners = [
                        {
                          kind: "success",
                          message: messages.hwpImageDeleted ?? "Image deleted.",
                        },
                      ];
                    },
                    messages,
                  );
                }}>${messages.hwpDeleteImage ?? "Delete Image"}</button>
            `
          : nothing
      }
    </div>
  `;
}

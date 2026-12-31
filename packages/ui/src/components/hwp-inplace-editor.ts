import type { DocumentInfo, HwpParagraphBox, PageInfo, VellumUiMessages } from "@vellum-sdk/core";
import { html, nothing, type TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import { ref } from "lit/directives/ref.js";
import {
  cancelHwpDraftTimer,
  flushHwpDraftCommit,
  getHwpEditState,
  type HwpEditState,
  isHwpMimeType,
  resolveViewerFromNode,
  runHwpEditCommand,
  scheduleHwpDraftCommit,
  syncHwpDraftFromSnapshot,
} from "../controllers/hwp-edit-controller.js";
import { elementStyle } from "../styles/element-style.js";
import {
  handleHwpLayerDragLeave,
  handleHwpLayerDragOver,
  handleHwpLayerDrop,
  isHwpParaDragging,
} from "./hwp-inplace-drop.js";
import { renderHwpInsertionZones } from "./hwp-inplace-zones.js";

function autoSizeTextarea(el: HTMLTextAreaElement): void {
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}

function syncSelection(state: HwpEditState, el: HTMLTextAreaElement): void {
  state.selectionStart = el.selectionStart ?? 0;
  state.selectionEnd = el.selectionEnd ?? 0;
}

function handleEnterSplit(
  event: KeyboardEvent,
  state: HwpEditState,
  messages: VellumUiMessages,
): void {
  event.preventDefault();
  const el = event.currentTarget as HTMLTextAreaElement;
  const viewer = resolveViewerFromNode(el);
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? start;
  const before = el.value.slice(0, start);
  const after = el.value.slice(end);
  state.draftText = before;
  state.dirty = before !== state.committedText;
  void flushHwpDraftCommit(viewer, state, messages);
  const nextPara = state.paraIndex + 1;
  void runHwpEditCommand(
    viewer,
    state,
    {
      op: "insertParagraph",
      sectionIndex: state.sectionIndex,
      paraIndex: nextPara,
      text: after,
    },
    () => {
      state.paraIndex = nextPara;
      state.pendingFocusPara = nextPara;
    },
    messages,
  );
}

function selectParagraph(
  event: Event,
  state: HwpEditState,
  paraIndex: number,
  messages: VellumUiMessages,
): void {
  event.stopPropagation();
  const viewer = resolveViewerFromNode(event.currentTarget);
  if (state.dirty && state.paraIndex !== paraIndex) {
    void flushHwpDraftCommit(viewer, state, messages);
  } else {
    cancelHwpDraftTimer(state);
  }
  state.paraIndex = paraIndex;
  state.pendingFocusPara = paraIndex;
  syncHwpDraftFromSnapshot(state, true);
  viewer?.requestUpdate();
}

function renderActiveEditor(
  box: HwpParagraphBox,
  state: HwpEditState,
  page: PageInfo,
  zoom: number,
  messages: VellumUiMessages,
): TemplateResult {
  const paraLabel = messages.hwpParagraphLabel ?? "Paragraph";
  const directLabel = messages.hwpDirectEditTag ?? "Direct edit";
  const fontSizePx = Math.max(
    10,
    Math.round((box.fontSizeRatio ?? 13.3 / page.height) * page.height * zoom),
  );
  const lineHeight = Math.max(1.1, (state.lineSpacing || 160) / 100);
  return html`
    <div class="hwp-inplace-editor" data-hwp-inplace-editor
      data-para-index=${box.paraIndex}
      ?data-focused=${state.inputFocused}
      ${elementStyle({
        left: `${box.x * 100}%`,
        top: `${box.y * 100}%`,
        width: `${Math.max(20, box.width * 100)}%`,
        "min-height": `${Math.max(2.2, box.height * 100)}%`,
      })}
      @pointerdown=${(e: Event) => e.stopPropagation()}
      @click=${(e: Event) => e.stopPropagation()}>
      <span class="hwp-direct-tag" data-hwp-direct-tag>${paraLabel} ${box.paraIndex + 1} · ${directLabel}</span>
      <textarea
        class="hwp-inplace-textarea"
        data-hwp-inplace-input
        aria-label=${`${paraLabel} ${box.paraIndex + 1} ${directLabel}`}
        rows="1"
        ${elementStyle({
          "font-size": `${fontSizePx}px`,
          "line-height": String(lineHeight),
          "text-align": state.align,
        })}
        .value=${live(state.draftText)}
        ${ref((el) => {
          if (!(el instanceof HTMLTextAreaElement)) return;
          autoSizeTextarea(el);
          if (state.pendingFocusPara === box.paraIndex) {
            state.pendingFocusPara = null;
            queueMicrotask(() => {
              el.focus();
              const end = el.value.length;
              el.setSelectionRange(end, end);
              autoSizeTextarea(el);
            });
          }
        })}
        @compositionstart=${() => {
          state.composing = true;
          cancelHwpDraftTimer(state);
        }}
        @compositionend=${(e: Event) => {
          const el = e.target as HTMLTextAreaElement;
          state.composing = false;
          state.draftText = el.value;
          state.dirty = state.draftText !== state.committedText;
          syncSelection(state, el);
          autoSizeTextarea(el);
          scheduleHwpDraftCommit(resolveViewerFromNode(e.currentTarget), state, messages);
        }}
        @input=${(e: Event) => {
          const el = e.target as HTMLTextAreaElement;
          state.draftText = el.value;
          state.dirty = state.draftText !== state.committedText;
          syncSelection(state, el);
          autoSizeTextarea(el);
          if (!state.composing) {
            scheduleHwpDraftCommit(resolveViewerFromNode(e.currentTarget), state, messages);
          }
        }}
        @select=${(e: Event) => syncSelection(state, e.target as HTMLTextAreaElement)}
        @keyup=${(e: Event) => syncSelection(state, e.target as HTMLTextAreaElement)}
        @mouseup=${(e: Event) => syncSelection(state, e.target as HTMLTextAreaElement)}
        @focus=${(e: Event) => {
          const el = e.target as HTMLTextAreaElement;
          state.inputFocused = true;
          autoSizeTextarea(el);
          resolveViewerFromNode(el)?.requestUpdate();
        }}
        @blur=${(e: Event) => {
          const el = e.target as HTMLTextAreaElement;
          state.inputFocused = false;
          if (!state.composing) {
            void flushHwpDraftCommit(resolveViewerFromNode(el), state, messages);
          }
          resolveViewerFromNode(el)?.requestUpdate();
        }}
        @keydown=${(e: KeyboardEvent) => {
          if (e.key === "Escape") {
            e.preventDefault();
            const target = e.currentTarget as HTMLTextAreaElement;
            void flushHwpDraftCommit(resolveViewerFromNode(target), state, messages);
            target.blur();
          } else if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !state.composing) {
            handleEnterSplit(e, state, messages);
          }
        }}></textarea>
    </div>
  `;
}

/** Renders clickable HWP paragraph regions and the active in-place text editor over the A4 sheet. */
export function renderHwpInplaceLayer(input: {
  doc: DocumentInfo;
  page: PageInfo;
  zoom: number;
  rotation: number;
  annotations: object;
  messages: VellumUiMessages;
}): TemplateResult | typeof nothing {
  if (!isHwpMimeType(input.doc.mimeType) || input.rotation !== 0) return nothing;
  const state = getHwpEditState(input.annotations, input.doc);
  if (!state.editing || (state.tool !== "text" && state.tool !== "paragraph")) return nothing;
  const boxes = (state.snapshot?.paragraphBoxes ?? []).filter(
    (box) => box.pageIndex === input.page.pageIndex,
  );
  if (boxes.length === 0) return nothing;
  return html`
    <div
      class="hwp-inplace-layer"
      data-hwp-inplace-layer
      ?data-drag-active=${isHwpParaDragging(state)}
      @dragover=${(e: DragEvent) => handleHwpLayerDragOver(e, boxes, state, input.page)}
      @dragleave=${(e: DragEvent) => handleHwpLayerDragLeave(e, state)}
      @drop=${(e: DragEvent) => handleHwpLayerDrop(e, boxes, state, input.page, input.messages)}>
      ${boxes.map((box) =>
        box.paraIndex === state.paraIndex
          ? renderActiveEditor(box, state, input.page, input.zoom, input.messages)
          : html`
              <button
                type="button"
                class="hwp-para-hit"
                data-hwp-para-hit=${box.paraIndex}
                aria-label=${`${input.messages.hwpParagraphLabel ?? "Paragraph"} ${box.paraIndex + 1}`}
                ${elementStyle({
                  left: `${box.x * 100}%`,
                  top: `${box.y * 100}%`,
                  width: `${Math.max(20, box.width * 100)}%`,
                  height: `${Math.max(2.2, box.height * 100)}%`,
                })}
                @pointerdown=${(e: Event) => e.stopPropagation()}
                @click=${(e: Event) => selectParagraph(e, state, box.paraIndex, input.messages)}
              ></button>
            `,
      )}
      ${renderHwpInsertionZones(boxes, state, input.page, input.zoom, input.messages)}
    </div>
  `;
}

import type { VellumUiMessages } from "@vellum-sdk/core";
import { html, nothing, type TemplateResult } from "lit";
import {
  type HwpEditState,
  resolveViewerFromNode,
  runHwpEditCommand,
} from "../controllers/hwp-edit-controller.js";

export function renderHwpMemoStrip(
  state: HwpEditState,
  messages: VellumUiMessages,
): TemplateResult | typeof nothing {
  const memos = state.snapshot?.memos ?? [];
  if (memos.length === 0) return nothing;
  const paraLabel = messages.hwpParagraphLabel ?? "Paragraph";
  return html`
    <div class="hwp-memo-list" data-hwp-memo-list role="list"
      aria-label=${messages.hwpToolMemo ?? "Memo"}>
      ${memos.map((memo, idx) => {
        const draft = state.memoDrafts[memo.id] ?? memo.text;
        return html`
          <div class="hwp-memo-row" data-hwp-memo-item=${memo.id} role="listitem">
            <span class="hwp-chip hwp-memo-meta">#${idx + 1} · ${memo.author || messages.aliasReviewer || "Reviewer"} · ${paraLabel} ${memo.paraIndex + 1}</span>
            <input type="text" class="note-input hwp-memo-edit-input"
              data-hwp-memo-edit=${memo.id}
              aria-label=${messages.hwpMemoContent ?? "Memo text"}
              .value=${draft}
              @input=${(e: Event) => {
                state.memoDrafts[memo.id] = (e.target as HTMLInputElement).value;
                resolveViewerFromNode(e.currentTarget)?.requestUpdate();
              }} />
            <button type="button" class="text-btn" data-action="hwp-update-memo"
              ?disabled=${!draft.trim() || draft.trim() === memo.text}
              @click=${(e: Event) => {
                const text = (state.memoDrafts[memo.id] ?? memo.text).trim();
                if (!text) return;
                void runHwpEditCommand(
                  resolveViewerFromNode(e.currentTarget),
                  state,
                  { op: "updateMemo", memoId: memo.id, text },
                  () => {
                    delete state.memoDrafts[memo.id];
                    state.banners = [
                      { kind: "success", message: messages.hwpMemoUpdated ?? "Memo updated." },
                    ];
                  },
                  messages,
                );
              }}>${messages.hwpMemoSave ?? "Save"}</button>
            <button type="button" class="text-btn danger" data-action="hwp-delete-memo"
              @click=${(e: Event) => {
                void runHwpEditCommand(
                  resolveViewerFromNode(e.currentTarget),
                  state,
                  { op: "deleteMemo", memoId: memo.id },
                  () => {
                    delete state.memoDrafts[memo.id];
                    state.banners = [
                      { kind: "success", message: messages.hwpMemoDeleted ?? "Memo deleted." },
                    ];
                  },
                  messages,
                );
              }}>${messages.hwpMemoDelete ?? "Delete"}</button>
          </div>
        `;
      })}
    </div>
  `;
}

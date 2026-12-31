import type { HwpParagraphBox, PageInfo, VellumUiMessages } from "@vellum-sdk/core";
import { html, nothing, type TemplateResult } from "lit";
import {
  type HwpEditState,
  resolveViewerFromNode,
  runHwpEditCommand,
} from "../controllers/hwp-edit-controller.js";
import { elementStyle } from "../styles/element-style.js";
import { getHwpDropPreview, insertHwpParagraphAt, sortHwpBoxes } from "./hwp-inplace-drop.js";

interface GapDragState {
  paraIndex: number;
  startY: number;
  baseSpacingPt: number;
  previewPt: number;
}

interface ZoneSpec {
  insertIndex: number;
  y: number;
  gapTargetPara: number | null;
  baseSpacingPt: number;
}

const GAP_DRAG_STATES = new WeakMap<HwpEditState, GapDragState | null>();

function startGapDrag(
  event: PointerEvent,
  state: HwpEditState,
  paraIndex: number,
  baseSpacingPt: number,
): void {
  event.preventDefault();
  event.stopPropagation();
  const el = event.currentTarget as HTMLElement;
  try {
    el.setPointerCapture(event.pointerId);
  } catch {
    // Pointer capture is optional in synthetic test events.
  }
  GAP_DRAG_STATES.set(state, {
    paraIndex,
    startY: event.clientY,
    baseSpacingPt,
    previewPt: baseSpacingPt,
  });
  resolveViewerFromNode(el)?.requestUpdate();
}

function moveGapDrag(event: PointerEvent, state: HwpEditState, zoom: number): void {
  const active = GAP_DRAG_STATES.get(state);
  if (!active) return;
  event.preventDefault();
  event.stopPropagation();
  const deltaPt = Math.round(((event.clientY - active.startY) / Math.max(0.25, zoom)) * 0.75);
  const nextPt = Math.max(0, Math.min(200, active.baseSpacingPt + deltaPt));
  if (nextPt === active.previewPt) return;
  active.previewPt = nextPt;
  resolveViewerFromNode(event.currentTarget)?.requestUpdate();
}

function endGapDrag(
  event: PointerEvent,
  state: HwpEditState,
  messages: VellumUiMessages,
  commit: boolean,
): void {
  const active = GAP_DRAG_STATES.get(state);
  if (!active) return;
  event.stopPropagation();
  const el = event.currentTarget as HTMLElement;
  try {
    el.releasePointerCapture(event.pointerId);
  } catch {
    // Ignore release failures when capture was not active.
  }
  GAP_DRAG_STATES.set(state, null);
  const viewer = resolveViewerFromNode(el);
  if (commit && active.previewPt !== active.baseSpacingPt) {
    const targetPara = active.paraIndex;
    const spacingBeforePt = active.previewPt;
    if (state.paraIndex === targetPara) state.spacingBeforePt = spacingBeforePt;
    void runHwpEditCommand(
      viewer,
      state,
      {
        op: "applyParaFormat",
        sectionIndex: state.sectionIndex,
        paraIndex: targetPara,
        format: { spacingBeforePt },
      },
      undefined,
      messages,
    );
  } else {
    viewer?.requestUpdate();
  }
}

function buildZoneSpecs(ordered: readonly HwpParagraphBox[]): ZoneSpec[] {
  const first = ordered[0];
  if (!first) return [];
  const zones: ZoneSpec[] = [
    {
      insertIndex: first.paraIndex,
      y: Math.max(0.008, first.y - 0.005),
      gapTargetPara: null,
      baseSpacingPt: 0,
    },
  ];
  for (let i = 0; i < ordered.length - 1; i++) {
    const cur = ordered[i];
    const next = ordered[i + 1];
    if (!cur || !next) continue;
    zones.push({
      insertIndex: next.paraIndex,
      y: Math.max(0.01, Math.min(0.95, (cur.y + cur.height + next.y) / 2)),
      gapTargetPara: next.paraIndex,
      baseSpacingPt: next.spacingBeforePt ?? 0,
    });
  }
  const last = ordered[ordered.length - 1];
  if (last) {
    zones.push({
      insertIndex: last.paraIndex + 1,
      y: Math.min(0.95, last.y + last.height + 0.006),
      gapTargetPara: null,
      baseSpacingPt: 0,
    });
  }
  return zones;
}

/** Renders hover `+` insertion zones, gap-spacing drag handles, and the live drop guide. */
export function renderHwpInsertionZones(
  boxes: readonly HwpParagraphBox[],
  state: HwpEditState,
  page: PageInfo,
  zoom: number,
  messages: VellumUiMessages,
): TemplateResult | typeof nothing {
  const ordered = sortHwpBoxes(boxes);
  const first = ordered[0];
  const leftPct = (first?.x ?? 0.14) * 100;
  const widthPct = Math.max(20, (first?.width ?? 0.72) * 100);
  const insertLabel = messages.hwpInsertHere ?? "Add paragraph here";
  const spacingHint = messages.hwpDragSpacingHint ?? "Drag up/down to adjust paragraph spacing";
  const paraLabel = messages.hwpParagraphLabel ?? "Paragraph";
  const activeGap = GAP_DRAG_STATES.get(state) ?? null;
  const preview = getHwpDropPreview(state);
  const zones = buildZoneSpecs(ordered);

  return html`
    ${zones.map((zone) => {
      const gapTargetPara = zone.gapTargetPara;
      const isAdjusting = gapTargetPara !== null && activeGap?.paraIndex === gapTargetPara;
      const gapPt = isAdjusting && activeGap ? activeGap.previewPt : zone.baseSpacingPt;
      return html`
        <div
          class="hwp-insert-zone"
          data-hwp-insert-zone
          ?data-adjusting=${isAdjusting}
          ${elementStyle({ left: `${leftPct}%`, top: `${zone.y * 100}%`, width: `${widthPct}%` })}>
          <span class="hwp-insert-line" aria-hidden="true"></span>
          <button
            type="button"
            class="hwp-insert-btn"
            data-hwp-insert-at=${zone.insertIndex}
            aria-label=${insertLabel}
            title=${insertLabel}
            @pointerdown=${(e: Event) => e.stopPropagation()}
            @click=${(e: Event) => {
              e.stopPropagation();
              insertHwpParagraphAt(
                resolveViewerFromNode(e.currentTarget),
                state,
                zone.insertIndex,
                0,
                messages,
              );
            }}>+</button>
          ${
            gapTargetPara !== null
              ? html`
                  <button
                    type="button"
                    class="hwp-gap-handle"
                    data-hwp-gap-handle=${gapTargetPara}
                    aria-label=${spacingHint}
                    title=${spacingHint}
                    @click=${(e: Event) => e.stopPropagation()}
                    @pointerdown=${(e: PointerEvent) =>
                      startGapDrag(e, state, gapTargetPara, zone.baseSpacingPt)}
                    @pointermove=${(e: PointerEvent) => moveGapDrag(e, state, zoom)}
                    @pointerup=${(e: PointerEvent) => endGapDrag(e, state, messages, true)}
                    @pointercancel=${(e: PointerEvent) => endGapDrag(e, state, messages, false)}
                  >${isAdjusting ? `↕ ${gapPt}pt` : "↕"}</button>
                `
              : nothing
          }
        </div>
      `;
    })}
    ${
      preview && preview.pageIndex === page.pageIndex
        ? html`
            <div
              class="hwp-drop-guide"
              data-hwp-drop-guide
              ${elementStyle({
                left: `${leftPct}%`,
                top: `${preview.guideY * 100}%`,
                width: `${widthPct}%`,
              })}>
              <span class="hwp-drop-badge">
                ${paraLabel} ${preview.insertIndex + 1}${preview.spacingBeforePt > 0 ? ` · +${preview.spacingBeforePt}pt` : ""}
              </span>
            </div>
          `
        : nothing
    }
  `;
}

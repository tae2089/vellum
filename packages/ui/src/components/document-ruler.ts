import type { PageInfo, Rotation, VellumUiMessages } from "@vellum-sdk/core";
import { html, nothing, type TemplateResult } from "lit";
import { isHwpMimeType, resolveViewerFromNode } from "../controllers/hwp-edit-controller.js";
import { elementStyle } from "../styles/element-style.js";
import type { ViewerShellProps } from "./viewer-shell.js";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export interface DocumentRulerState {
  visible: boolean;
  scrollLeft: number;
}

export interface RulerTick {
  cm: number;
  leftPct: number;
  major: boolean;
}

export interface RulerGeometry {
  pageWidthPx: number;
  totalCm: number;
  leftMarginPct: number;
  rightMarginPct: number;
  ticks: RulerTick[];
}

const RULER_STATES = new WeakMap<object, DocumentRulerState>();

export function supportsDocumentRuler(mimeType?: string): boolean {
  if (!mimeType) return false;
  return mimeType.toLowerCase() === DOCX_MIME || isHwpMimeType(mimeType);
}

export function getDocumentRulerState(ownerKey: object): DocumentRulerState {
  const existing = RULER_STATES.get(ownerKey);
  if (existing) return existing;
  const fresh: DocumentRulerState = { visible: true, scrollLeft: 0 };
  RULER_STATES.set(ownerKey, fresh);
  return fresh;
}

export function computeRulerGeometry(
  page: PageInfo,
  mimeType: string,
  zoom: number,
  rotation: Rotation,
): RulerGeometry {
  const swapped = rotation === 90 || rotation === 270;
  const rawW = Math.max(1, swapped ? page.height : page.width);
  const pageWidthPx = Math.max(1, rawW * Math.max(0.1, zoom));
  const isDocx = mimeType.toLowerCase() === DOCX_MIME;
  const ppi = isDocx ? 72 : 96;
  const totalCm = (rawW / ppi) * 2.54;
  const margins = page.margins;
  const rawLeft = swapped ? (margins?.bottom ?? 0) : (margins?.left ?? 0);
  const rawRight = swapped ? (margins?.top ?? 0) : (margins?.right ?? 0);
  const leftMarginPct = Math.max(0, Math.min(45, (rawLeft / rawW) * 100));
  const rightMarginPct = Math.max(0, Math.min(45, (rawRight / rawW) * 100));
  const maxHalfSteps = Math.floor(totalCm * 2);
  const ticks: RulerTick[] = [];
  for (let i = 0; i <= maxHalfSteps; i++) {
    const cm = i / 2;
    const leftPct = (cm / totalCm) * 100;
    if (leftPct > 100.01) break;
    ticks.push({ cm, leftPct, major: i % 2 === 0 });
  }
  return { pageWidthPx, totalCm, leftMarginPct, rightMarginPct, ticks };
}

export function syncRulerScrollLeft(ownerKey: object, viewport: HTMLElement | null): void {
  if (!viewport) return;
  const state = getDocumentRulerState(ownerKey);
  const next = viewport.scrollLeft;
  if (Math.abs(state.scrollLeft - next) < 0.5) return;
  state.scrollLeft = next;
  const track = viewport.closest(".stage")?.querySelector<HTMLElement>("[data-doc-ruler-track]");
  if (track) track.style.transform = `translateX(${-next}px)`;
}

export function documentRulerChrome(props: ViewerShellProps) {
  const st = props.viewerState;
  const doc = st?.document;
  if (!doc || !supportsDocumentRuler(doc.mimeType)) {
    return { toggle: undefined, bar: nothing };
  }
  const rulerState = getDocumentRulerState(props.annotations);
  const pageIdx = Math.max(0, (st?.currentPage ?? 1) - 1);
  const page = doc.pages[pageIdx] ?? doc.pages[0];
  const label = props.messages.hwpRulerToggle ?? "Ruler";
  const toggle = {
    visible: rulerState.visible,
    label,
    onToggle: (target: EventTarget | null) => {
      rulerState.visible = !rulerState.visible;
      resolveViewerFromNode(target)?.requestUpdate();
    },
  };
  if (!rulerState.visible || !page) {
    return { toggle, bar: nothing };
  }
  const geom = computeRulerGeometry(page, doc.mimeType, st.zoom ?? 1, st.rotation ?? 0);
  const bar = renderDocumentRulerBar(geom, rulerState.scrollLeft, props.messages);
  return { toggle, bar };
}

function renderDocumentRulerBar(
  geom: RulerGeometry,
  scrollLeft: number,
  messages: VellumUiMessages,
): TemplateResult {
  return html`
    <div
      class="doc-ruler-bar"
      data-doc-ruler
      role="region"
      aria-label=${messages.hwpRulerLabel ?? "Document horizontal ruler"}
    >
      <div
        class="doc-ruler-track"
        data-doc-ruler-track
        ${elementStyle({
          width: `${geom.pageWidthPx}px`,
          transform: scrollLeft > 0 ? `translateX(${-scrollLeft}px)` : "none",
        })}
      >
        ${
          geom.leftMarginPct > 0
            ? html`<span class="doc-ruler-margin left" data-ruler-margin="left" ${elementStyle({ width: `${geom.leftMarginPct}%` })}></span>`
            : nothing
        }
        ${
          geom.rightMarginPct > 0
            ? html`<span class="doc-ruler-margin right" data-ruler-margin="right" ${elementStyle({ width: `${geom.rightMarginPct}%` })}></span>`
            : nothing
        }
        ${geom.ticks.map(
          (t) => html`
            <span class="doc-ruler-tick ${t.major ? "major" : "minor"}" ${elementStyle({ left: `${t.leftPct}%` })}></span>
            ${
              t.major && t.cm > 0 && t.leftPct < 98
                ? html`<span class="doc-ruler-num" ${elementStyle({ left: `${t.leftPct}%` })}>${t.cm}</span>`
                : nothing
            }
          `,
        )}
      </div>
    </div>
  `;
}

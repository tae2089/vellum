import {
  compareMeasurementsToReferenceScale,
  formatMeasurement,
  formatScaleValue,
  getMessages,
  type MeasurementItem,
  type MeasurementPoint,
  type MeasurementScale,
  type MeasurementScaleComparison,
  type MeasurementSegment,
  normalizeMeasurementIds,
  type SnapTarget,
  snapPointToSegments,
  type VellumLocale,
} from "@vellum-sdk/core";
import { css, html, LitElement, type PropertyValues, svg } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { placeAreaMeasurementLabel } from "./measurement-area-label.js";

function computeAnchor(points: MeasurementPoint[]): MeasurementPoint {
  if (points.length === 0) return { x: 0, y: 0 };
  let sx = 0;
  let sy = 0;
  for (const p of points) {
    sx += p.x;
    sy += p.y;
  }
  return { x: sx / points.length, y: sy / points.length };
}

function getSnapLabel(kind: SnapTarget["kind"], locale: VellumLocale): string {
  const ui = getMessages(locale).ui;
  if (kind === "endpoint") return ui.snapEndpoint;
  if (kind === "midpoint") return ui.snapMidpoint;
  return ui.snapIntersection;
}

export function renderSnapIndicator(snap: SnapTarget | null, locale: VellumLocale = "en") {
  if (!snap) return null;
  const label = getSnapLabel(snap.kind, locale);
  const color =
    snap.kind === "endpoint" ? "#16a34a" : snap.kind === "midpoint" ? "#d97706" : "#dc2626";
  const marker =
    snap.kind === "endpoint"
      ? svg`<rect x=${snap.x - 5} y=${snap.y - 5} width="10" height="10" fill="none" stroke=${color} stroke-width="2" />`
      : snap.kind === "midpoint"
        ? svg`<polygon points="${snap.x},${snap.y - 6} ${snap.x - 6},${snap.y + 5} ${snap.x + 6},${snap.y + 5}" fill="none" stroke=${color} stroke-width="2" />`
        : svg`<path d="M ${snap.x - 5} ${snap.y - 5} L ${snap.x + 5} ${snap.y + 5} M ${snap.x + 5} ${snap.y - 5} L ${snap.x - 5} ${snap.y + 5}" stroke=${color} stroke-width="2" />`;
  return svg`
    <g class="snap-indicator" data-snap-kind=${snap.kind}>
      <line x1=${snap.x - 12} y1=${snap.y} x2=${snap.x + 12} y2=${snap.y} stroke=${color} stroke-width="1" stroke-dasharray="2 2" />
      <line x1=${snap.x} y1=${snap.y - 12} x2=${snap.x} y2=${snap.y + 12} stroke=${color} stroke-width="1" stroke-dasharray="2 2" />
      ${marker}
      <text x=${snap.x + 9} y=${Math.max(12, snap.y - 8)} fill=${color} font-size="11" font-weight="700" class="measurement-label">${label}</text>
    </g>
  `;
}

export function formatScaleBadgeText(scale: MeasurementScale, locale: VellumLocale = "en"): string {
  const ui = getMessages(locale).ui;
  const label = ui.measurementScaleLabel ?? (locale === "ko" ? "축척" : "Scale");
  return `${label}: ${formatScaleValue(scale.pixelsPerUnit)} px / ${scale.unit}`;
}

export function renderMeasurementShapes(
  items: MeasurementItem[],
  comparisonsById?: ReadonlyMap<string, MeasurementScaleComparison>,
) {
  return normalizeMeasurementIds(items).map((item) => {
    const comparison = comparisonsById?.get(item.id);
    const scaleStatus = comparison?.status;
    const isMismatch = scaleStatus === "mismatch";
    const color = isMismatch ? "#d97706" : (item.color ?? "#2563eb");
    const dash = isMismatch ? "6 4" : undefined;
    const ptsAttr = item.points.map((p) => `${p.x},${p.y}`).join(" ");
    const area = item.kind === "area";
    const anchor = computeAnchor(item.points);
    const text = item.label ?? formatMeasurement(item);

    return svg`
      <g class="measurement-item" data-measurement-id=${item.id} data-kind=${item.kind} data-scale-status=${scaleStatus ?? ""}>
        ${
          area
            ? svg`<polygon points=${ptsAttr} fill=${color} fill-opacity="0.18" stroke=${color} stroke-width="2" stroke-dasharray=${dash ?? "none"} />`
            : svg`<polyline points=${ptsAttr} fill="none" stroke=${color} stroke-width="2" stroke-dasharray=${dash ?? "none"} />`
        }
        ${item.points.map(
          (p) =>
            svg`<circle cx=${p.x} cy=${p.y} r="3.5" fill=${color} stroke="#ffffff" stroke-width="1" />`,
        )}
        ${area ? svg`<line stroke=${color} visibility="hidden" aria-hidden="true" />` : null}
        <text
          x=${anchor.x}
          y=${Math.max(14, anchor.y - 6)}
          text-anchor="middle"
          fill="#0f172a"
          font-size="11"
          font-weight="600"
          class="measurement-label"
        >${text}</text>
      </g>
    `;
  });
}

/** Converts client pointer coordinates to SVG `viewBox` coordinates accounting for `xMidYMid meet` letterboxing (#1367). */
export function clientPointToSvgViewBox(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  viewW: number,
  viewH: number,
): MeasurementPoint | null {
  if (!(rect.width > 0 && rect.height > 0 && viewW > 0 && viewH > 0)) return null;
  const scale = viewBoxScale(rect, viewW, viewH);
  const offsetX = (rect.width - viewW * scale) / 2;
  const offsetY = (rect.height - viewH * scale) / 2;
  return {
    x: (clientX - rect.left - offsetX) / scale,
    y: (clientY - rect.top - offsetY) / scale,
  };
}

function viewBoxScale(
  rect: { width: number; height: number },
  viewW: number,
  viewH: number,
): number {
  return Math.min(rect.width / viewW, rect.height / viewH);
}

function resolveScaleNotice(
  measurements: MeasurementItem[],
  referenceScale: MeasurementScale | null | undefined,
  locale: VellumLocale,
): {
  comparisonsById?: ReadonlyMap<string, MeasurementScaleComparison>;
  status: "mismatch" | "unset" | null;
  text: string | null;
} {
  if (referenceScale === undefined) return { status: null, text: null };
  const ui = getMessages(locale).ui;
  const report = compareMeasurementsToReferenceScale(measurements, referenceScale, { locale });
  const comparisonsById = new Map(report.items.map((item) => [item.itemId, item]));
  if (report.mismatchCount > 0) {
    return {
      comparisonsById,
      status: "mismatch",
      text: `${ui.measurementScaleMismatch ?? ""} (${report.mismatchCount}): ${ui.measurementScaleMismatchNotice ?? ""}`,
    };
  }
  if (report.unsetCount > 0) {
    return {
      comparisonsById,
      status: "unset",
      text: `${ui.measurementScaleUnset ?? ""}: ${ui.measurementScaleUnsetNotice ?? ""}`,
    };
  }
  return { comparisonsById, status: null, text: null };
}

@customElement("vellum-measurement-layer")
export class VellumMeasurementLayerElement extends LitElement {
  static styles = css`
    :host {
      display: block;
      position: relative;
      width: 100%;
      height: 100%;
      font-family: system-ui, -apple-system, sans-serif;
      background: var(--vellum-tool-raised, #f8fafc);
      border: 1px solid var(--vellum-tool-border, #cbd5e1);
      border-radius: 8px;
      overflow: hidden;
    }
    svg {
      display: block;
      width: 100%;
      height: 100%;
    }
    .scale-badge {
      position: absolute;
      top: 8px;
      right: 8px;
      padding: 3px 8px;
      border-radius: 999px;
      background: rgba(15, 23, 42, 0.85);
      color: #ffffff;
      font-size: 11px;
      font-weight: 600;
    }
    .snap-badge {
      position: absolute;
      top: 8px;
      left: 8px;
      padding: 3px 8px;
      border-radius: 999px;
      background: rgba(22, 163, 74, 0.92);
      color: #ffffff;
      font-size: 11px;
      font-weight: 600;
    }
    .scale-notice {
      position: absolute;
      bottom: 8px;
      left: 8px;
      right: 8px;
      padding: 4px 10px;
      border-radius: 6px;
      font-size: 11px;
      font-weight: 600;
      border: 1px solid #f59e0b;
      background: rgba(254, 243, 199, 0.94);
      color: #92400e;
    }
    .scale-notice[data-status="unset"] {
      border-color: #94a3b8;
      background: rgba(241, 245, 249, 0.94);
      color: #334155;
    }
    .measurement-label {
      paint-order: stroke;
      stroke: #ffffff;
      stroke-width: 3px;
      stroke-linejoin: round;
    }
  `;

  @property({ type: Number }) width = 600;
  @property({ type: Number }) height = 400;
  @property({ type: Array }) snapSegments: MeasurementSegment[] = [];
  @property({ type: Number }) snapTolerancePx = 12;
  @property({ type: String }) locale: VellumLocale = "en";
  @property({ attribute: false }) scale: MeasurementScale = { pixelsPerUnit: 10, unit: "mm" };
  @property({ attribute: false }) referenceScale: MeasurementScale | null | undefined = undefined;
  @property({ attribute: false }) snapPreview: SnapTarget | null = null;
  @state() private activeSnap: SnapTarget | null = null;
  private lastPointerClient: MeasurementPoint | null = null;
  private snapResizeObserver?: ResizeObserver;

  private measurementItems: MeasurementItem[] = [];

  /** Reads the measurement records with document-wide unique IDs for selection and sharing. */
  @property({ type: Array })
  get measurements(): MeasurementItem[] {
    return this.measurementItems;
  }

  set measurements(items: MeasurementItem[]) {
    this.measurementItems = normalizeMeasurementIds(items ?? []);
  }

  private snapsEqual(a: SnapTarget | null, b: SnapTarget | null): boolean {
    if (a === b) return true;
    if (!a || !b) return false;
    return a.kind === b.kind && a.x === b.x && a.y === b.y && a.distance === b.distance;
  }

  private emitSnapChange(): void {
    this.dispatchEvent(
      new CustomEvent("snap-change", {
        detail: { snap: this.activeSnap },
        bubbles: true,
        composed: true,
      }),
    );
  }

  override connectedCallback(): void {
    super.connectedCallback();
    const svgEl = this.shadowRoot?.querySelector("svg");
    if (svgEl) this.observeSnapSize(svgEl);
  }

  override disconnectedCallback(): void {
    this.snapResizeObserver?.disconnect();
    this.snapResizeObserver = undefined;
    this.lastPointerClient = null;
    this.activeSnap = null;
    super.disconnectedCallback();
  }

  protected override updated(changed: PropertyValues<this>): void {
    const svgEl = this.renderRoot.querySelector("svg");
    if (!svgEl) return;
    this.observeSnapSize(svgEl);
    if (changed.has("measurements") || changed.has("width") || changed.has("height")) {
      const view = { width: this.width, height: this.height };
      const areas = this.measurements.filter(({ kind }) => kind === "area");
      const groups = this.renderRoot.querySelectorAll<SVGGElement>(
        '.measurement-item[data-kind="area"]',
      );
      groups.forEach((group, index) => {
        placeAreaMeasurementLabel(group, areas[index].points, view);
      });
    }
    if (
      changed.has("width") ||
      changed.has("height") ||
      changed.has("snapSegments") ||
      changed.has("snapTolerancePx")
    ) {
      this.refreshSnap(svgEl);
    }
  }

  private observeSnapSize(svgEl: SVGSVGElement): void {
    if (this.snapResizeObserver || !this.isConnected) return;
    this.snapResizeObserver = new ResizeObserver(() => this.refreshSnap(svgEl));
    this.snapResizeObserver.observe(svgEl);
  }

  private refreshSnap(svgEl: SVGSVGElement): void {
    const next = this.snapAtPointer(svgEl);
    if (this.snapsEqual(this.activeSnap, next)) return;
    this.activeSnap = next;
    this.emitSnapChange();
  }

  private snapAtPointer(svgEl: SVGSVGElement): SnapTarget | null {
    const pointer = this.lastPointerClient;
    if (!pointer) return null;
    const rect = svgEl.getBoundingClientRect();
    const pt = clientPointToSvgViewBox(pointer.x, pointer.y, rect, this.width, this.height);
    return pt
      ? snapPointToSegments(pt, this.snapSegments, {
          tolerancePx: this.snapTolerancePx,
          pixelsPerUnit: viewBoxScale(rect, this.width, this.height),
        })
      : null;
  }

  private handlePointerMove(e: PointerEvent): void {
    this.lastPointerClient = { x: e.clientX, y: e.clientY };
    this.activeSnap = this.snapAtPointer(e.currentTarget as SVGSVGElement);
    this.emitSnapChange();
  }

  private handlePointerLeave(): void {
    this.lastPointerClient = null;
    if (this.activeSnap !== null) {
      this.activeSnap = null;
      this.emitSnapChange();
    }
  }

  render() {
    const ui = getMessages(this.locale).ui;
    const snap = this.snapPreview ?? this.activeSnap;
    const overlayLabel =
      ui.measurementOverlayLabel ??
      (this.locale === "ko" ? "측정 오버레이" : "Measurement Overlay");
    const notice = resolveScaleNotice(this.measurements, this.referenceScale, this.locale);
    return html`
      ${
        snap
          ? html`<div class="snap-badge" data-snap-badge>${getSnapLabel(snap.kind, this.locale)} (${snap.x}, ${snap.y})</div>`
          : null
      }
      <div class="scale-badge" data-scale-badge>
        ${formatScaleBadgeText(this.scale, this.locale)}
      </div>
      <svg
        viewBox="0 0 ${this.width} ${this.height}"
        role="img"
        aria-label=${overlayLabel}
        @pointermove=${this.handlePointerMove}
        @pointerleave=${this.handlePointerLeave}
      >
        ${renderMeasurementShapes(this.measurements, notice.comparisonsById)}
        ${renderSnapIndicator(snap, this.locale)}
      </svg>
      ${
        notice.status && notice.text
          ? html`<div class="scale-notice" role="status" data-scale-notice data-status=${notice.status}>${notice.text}</div>`
          : null
      }
    `;
  }
}

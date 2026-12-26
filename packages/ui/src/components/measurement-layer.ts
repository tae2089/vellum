import {
  formatMeasurement,
  getMessages,
  type MeasurementItem,
  type MeasurementPoint,
  type MeasurementScale,
  type MeasurementSegment,
  type SnapTarget,
  snapPointToSegments,
  type VellumLocale,
} from "@vellum/core";
import { css, html, LitElement, svg } from "lit";
import { customElement, property, state } from "lit/decorators.js";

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

export function renderMeasurementShapes(items: MeasurementItem[]) {
  return items.map((item) => {
    const color = item.color ?? "#2563eb";
    const ptsAttr = item.points.map((p) => `${p.x},${p.y}`).join(" ");
    const anchor = computeAnchor(item.points);
    const text = item.label ?? formatMeasurement(item);

    return svg`
      <g class="measurement-item" data-measurement-id=${item.id} data-kind=${item.kind}>
        ${
          item.kind === "area"
            ? svg`<polygon points=${ptsAttr} fill=${color} fill-opacity="0.18" stroke=${color} stroke-width="2" />`
            : svg`<polyline points=${ptsAttr} fill="none" stroke=${color} stroke-width="2" />`
        }
        ${item.points.map(
          (p) =>
            svg`<circle cx=${p.x} cy=${p.y} r="3.5" fill=${color} stroke="#ffffff" stroke-width="1" />`,
        )}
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
  const scale = Math.min(rect.width / viewW, rect.height / viewH);
  const offsetX = (rect.width - viewW * scale) / 2;
  const offsetY = (rect.height - viewH * scale) / 2;
  return {
    x: (clientX - rect.left - offsetX) / scale,
    y: (clientY - rect.top - offsetY) / scale,
  };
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
      background: #f8fafc;
      border: 1px solid #cbd5e1;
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
    .measurement-label {
      paint-order: stroke;
      stroke: #ffffff;
      stroke-width: 3px;
      stroke-linejoin: round;
    }
  `;

  @property({ type: Number }) width = 600;
  @property({ type: Number }) height = 400;
  @property({ type: Array }) measurements: MeasurementItem[] = [];
  @property({ type: Array }) snapSegments: MeasurementSegment[] = [];
  @property({ type: Number }) snapTolerancePx = 12;
  @property({ type: String }) locale: VellumLocale = "en";
  @property({ attribute: false }) scale: MeasurementScale = { pixelsPerUnit: 10, unit: "mm" };
  @property({ attribute: false }) snapPreview: SnapTarget | null = null;
  @state() private activeSnap: SnapTarget | null = null;

  private handlePointerMove(e: PointerEvent): void {
    const svgEl = e.currentTarget as SVGSVGElement;
    const pt = clientPointToSvgViewBox(
      e.clientX,
      e.clientY,
      svgEl.getBoundingClientRect(),
      this.width,
      this.height,
    );
    if (!pt) return;
    this.activeSnap = snapPointToSegments(pt, this.snapSegments, {
      tolerancePx: this.snapTolerancePx,
    });
    this.dispatchEvent(
      new CustomEvent("snap-change", {
        detail: { snap: this.activeSnap },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private handlePointerLeave(): void {
    this.activeSnap = null;
  }

  render() {
    const snap = this.snapPreview ?? this.activeSnap;
    return html`
      ${
        snap
          ? html`<div class="snap-badge" data-snap-badge>${getSnapLabel(snap.kind, this.locale)} (${Math.round(snap.x)}, ${Math.round(snap.y)})</div>`
          : null
      }
      <div class="scale-badge" data-scale-badge>
        Scale: ${this.scale.pixelsPerUnit} px / ${this.scale.unit}
      </div>
      <svg
        viewBox="0 0 ${this.width} ${this.height}"
        role="img"
        aria-label="Measurement Overlay"
        @pointermove=${this.handlePointerMove}
        @pointerleave=${this.handlePointerLeave}
      >
        ${renderMeasurementShapes(this.measurements)}
        ${renderSnapIndicator(snap, this.locale)}
      </svg>
    `;
  }
}

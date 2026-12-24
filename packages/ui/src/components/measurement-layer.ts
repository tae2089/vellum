import {
  formatMeasurement,
  type MeasurementItem,
  type MeasurementPoint,
  type MeasurementScale,
} from "@vellum/core";
import { css, html, LitElement, svg } from "lit";
import { customElement, property } from "lit/decorators.js";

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
  @property({ attribute: false }) scale: MeasurementScale = { pixelsPerUnit: 10, unit: "mm" };

  render() {
    return html`
      <div class="scale-badge" data-scale-badge>
        Scale: ${this.scale.pixelsPerUnit} px / ${this.scale.unit}
      </div>
      <svg viewBox="0 0 ${this.width} ${this.height}" role="img" aria-label="Measurement Overlay">
        ${renderMeasurementShapes(this.measurements)}
      </svg>
    `;
  }
}

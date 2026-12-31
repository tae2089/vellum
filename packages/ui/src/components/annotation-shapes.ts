import {
  type Annotation,
  type AnnotationColor,
  isSafeAnnotationImageDataUrl,
  type Rotation,
  resolveStrokeWidthPt,
} from "@vellum-sdk/core";
import { html, nothing, svg, type TemplateResult } from "lit";
import { toDisplayPoint, toDisplayRect } from "../controllers/annotation-controller.js";
import { elementStyle, rectStyle } from "../styles/element-style.js";

function toRgba(color: AnnotationColor, alphaOverride?: number): string {
  const alpha = alphaOverride ?? color.a / 255;
  return `rgba(${color.r}, ${color.g}, ${color.b}, ${alpha.toFixed(2)})`;
}

/** Builds a scalloped revision-cloud SVG path around `(x, y, w, h)`. */
export function buildCloudSvgPath(x: number, y: number, w: number, h: number): string {
  const edges: Array<{ x1: number; y1: number; x2: number; y2: number; nx: number; ny: number }> = [
    { x1: x, y1: y, x2: x + w, y2: y, nx: 0, ny: -1 },
    { x1: x + w, y1: y, x2: x + w, y2: y + h, nx: 1, ny: 0 },
    { x1: x + w, y1: y + h, x2: x, y2: y + h, nx: 0, ny: 1 },
    { x1: x, y1: y + h, x2: x, y2: y, nx: -1, ny: 0 },
  ];
  const segs: string[] = [`M${x.toFixed(2)},${y.toFixed(2)}`];
  for (const edge of edges) {
    const len = Math.hypot(edge.x2 - edge.x1, edge.y2 - edge.y1);
    const count = Math.max(2, Math.round(len / 5));
    const step = len / count;
    const bulge = Math.min(3.5, Math.max(1.2, step * 0.6));
    for (let i = 0; i < count; i++) {
      const tMid = (i + 0.5) / count;
      const tEnd = (i + 1) / count;
      const cx = edge.x1 + (edge.x2 - edge.x1) * tMid + edge.nx * bulge;
      const cy = edge.y1 + (edge.y2 - edge.y1) * tMid + edge.ny * bulge;
      const ex = edge.x1 + (edge.x2 - edge.x1) * tEnd;
      const ey = edge.y1 + (edge.y2 - edge.y1) * tEnd;
      segs.push(`Q${cx.toFixed(2)},${cy.toFixed(2)} ${ex.toFixed(2)},${ey.toFixed(2)}`);
    }
  }
  segs.push("Z");
  return segs.join(" ");
}

/**
 * The stamp keeps the box it has on the unturned page and turns about its centre. Turning the
 * already turned box would lay the border across its own label (#2568).
 */
function stampBox(
  rect: Annotation["rect"],
  display: Annotation["rect"],
  rotation: Rotation,
  zoom: number,
  page: { width: number; height: number } | undefined,
  stampAngle = -6,
): Record<string, string> {
  if (!page) return { ...rectStyle(display), transform: `rotate(${rotation + stampAngle}deg)` };
  return {
    left: `${(display.x + display.width / 2) * 100}%`,
    top: `${(display.y + display.height / 2) * 100}%`,
    width: `${rect.width * page.width * zoom}px`,
    height: `${rect.height * page.height * zoom}px`,
    transform: `translate(-50%, -50%) rotate(${rotation + stampAngle}deg)`,
  };
}

export function renderExtendedShape(
  annot: Annotation,
  selectedClass: string,
  rotation: Rotation,
  selectClick: (event: Event) => void,
  zoom = 1,
  page?: { width: number; height: number },
): TemplateResult | typeof nothing {
  switch (annot.kind.type) {
    case "stamp": {
      const display = toDisplayRect(annot.rect, rotation);
      const color = toRgba(annot.color);
      const hasImage = isSafeAnnotationImageDataUrl(annot.kind.imageDataUrl);
      return html`
        <div
          class="annot-item annot-stamp ${hasImage ? "annot-stamp-image" : ""} ${selectedClass}"
          data-annot-id=${annot.id}
          data-annot-type="stamp"
          data-stamp-label=${annot.kind.label}
          ${elementStyle({
            ...stampBox(annot.rect, display, rotation, zoom, page, annot.kind.rotationDeg ?? -6),
            "border-color": color,
            color,
          })}
          @click=${selectClick}
        >
          ${
            hasImage
              ? html`<img class="annot-signature-img" src=${annot.kind.imageDataUrl} alt=${annot.kind.label} draggable="false" />`
              : annot.kind.label
          }
        </div>
      `;
    }
    case "watermark": {
      const color = toRgba(annot.color, Math.max(0.05, Math.min(1, annot.kind.opacity)));
      // The container fills the displayed page. The physical limits scale with zoom.
      const fontSize = `clamp(${24 * zoom}px, 8cqmin, ${72 * zoom}px)`;
      const transform = `rotate(${annot.kind.rotationDeg + rotation}deg)`;
      return html`
        <div
          class="annot-item annot-watermark ${selectedClass}"
          data-annot-id=${annot.id}
          data-annot-type="watermark"
          ${elementStyle({ left: "0", top: "0", width: "100%", height: "100%", color })}
          @click=${selectClick}
        >
          <span ${elementStyle({ transform, "font-size": fontSize })}>${annot.kind.text}</span>
        </div>
      `;
    }
    case "arrow": {
      const s = toDisplayPoint(annot.kind.start, rotation);
      const e = toDisplayPoint(annot.kind.end, rotation);
      const color = toRgba(annot.color);
      const markerId = `arrow-${annot.id}`;
      const pageW = Math.max(1, page?.width ?? 600);
      const strokePct = Math.max(
        0.4,
        (resolveStrokeWidthPt(annot.kind.strokeWidth, pageW) / pageW) * 100,
      );
      return html`
        <svg class="annot-svg ${selectedClass}" viewBox="0 0 100 100" preserveAspectRatio="none" data-annot-id=${annot.id} data-annot-type="arrow">
          ${svg`
            <defs>
              <marker id=${markerId} markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
                <path d="M0,0 L6,3 L0,6 Z" fill=${color} />
              </marker>
            </defs>
            <line
              x1=${(s.x * 100).toFixed(2)}
              y1=${(s.y * 100).toFixed(2)}
              x2=${(e.x * 100).toFixed(2)}
              y2=${(e.y * 100).toFixed(2)}
              stroke=${color}
              stroke-width=${strokePct.toFixed(2)}
              marker-end="url(#${markerId})"
              @click=${selectClick}
            />
          `}
        </svg>
      `;
    }
    case "cloud": {
      const display = toDisplayRect(annot.rect, rotation);
      const stroke = toRgba(annot.color);
      const pageW = Math.max(1, page?.width ?? 600);
      const sw = Math.max(
        0.4,
        (resolveStrokeWidthPt(annot.kind.strokeWidth, pageW) / pageW) * 100,
      ).toFixed(2);
      const d = buildCloudSvgPath(
        display.x * 100,
        display.y * 100,
        display.width * 100,
        display.height * 100,
      );
      return html`
        <svg class="annot-svg ${selectedClass}" viewBox="0 0 100 100" preserveAspectRatio="none" data-annot-id=${annot.id} data-annot-type="cloud">
          ${svg`<path d=${d} fill="none" stroke=${stroke} stroke-width=${sw} stroke-linejoin="round" @click=${selectClick} />`}
        </svg>
      `;
    }
    case "polygon": {
      const pts = annot.kind.vertices
        .map((p) => toDisplayPoint(p, rotation))
        .map((p) => `${(p.x * 100).toFixed(2)},${(p.y * 100).toFixed(2)}`)
        .join(" ");
      const stroke = toRgba(annot.color);
      const pageW = Math.max(1, page?.width ?? 600);
      const sw = Math.max(
        0.4,
        (resolveStrokeWidthPt(annot.kind.strokeWidth, pageW) / pageW) * 100,
      ).toFixed(2);
      const isOpen = annot.kind.closed === false;
      return html`
        <svg class="annot-svg ${selectedClass}" viewBox="0 0 100 100" preserveAspectRatio="none" data-annot-id=${annot.id} data-annot-type=${isOpen ? "polyline" : "polygon"}>
          ${
            isOpen
              ? svg`<polyline points=${pts} fill="none" stroke=${stroke} stroke-width=${sw} @click=${selectClick} />`
              : svg`<polygon points=${pts} fill="none" stroke=${stroke} stroke-width=${sw} @click=${selectClick} />`
          }
        </svg>
      `;
    }
    case "callout": {
      const display = toDisplayRect(annot.rect, rotation);
      const a = toDisplayPoint(annot.kind.anchor, rotation);
      const k = toDisplayPoint(annot.kind.knee, rotation);
      return html`
        <svg class="annot-svg" viewBox="0 0 100 100" preserveAspectRatio="none">
          ${svg`
            <polyline
              points="${(a.x * 100).toFixed(2)},${(a.y * 100).toFixed(2)} ${(k.x * 100).toFixed(2)},${(k.y * 100).toFixed(2)}"
              fill="none"
              stroke=${toRgba(annot.color)}
              stroke-width="0.4"
              @click=${selectClick}
            />
          `}
        </svg>
        <div
          class="annot-item annot-freetext ${selectedClass}"
          data-annot-id=${annot.id}
          data-annot-type="callout"
          ${elementStyle({
            ...rectStyle(display),
            color: toRgba(annot.color),
            "font-size": `${Math.max(6, 13 * zoom).toFixed(2)}px`,
          })}
          @click=${selectClick}
        >
          ${annot.kind.text}
        </div>
      `;
    }
    default:
      return nothing;
  }
}

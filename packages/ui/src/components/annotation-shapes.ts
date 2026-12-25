import {
  type Annotation,
  type AnnotationColor,
  isSafeAnnotationImageDataUrl,
  type Rotation,
} from "@vellum/core";
import { html, nothing, svg, type TemplateResult } from "lit";
import { toDisplayPoint, toDisplayRect } from "../controllers/annotation-controller.js";

function toRgba(color: AnnotationColor, alphaOverride?: number): string {
  const alpha = alphaOverride ?? color.a / 255;
  return `rgba(${color.r}, ${color.g}, ${color.b}, ${alpha.toFixed(2)})`;
}

function rectCss(rect: { x: number; y: number; width: number; height: number }): string {
  return [
    `left:${(rect.x * 100).toFixed(4)}%`,
    `top:${(rect.y * 100).toFixed(4)}%`,
    `width:${(rect.width * 100).toFixed(4)}%`,
    `height:${(rect.height * 100).toFixed(4)}%`,
  ].join(";");
}

export function renderExtendedShape(
  annot: Annotation,
  selectedClass: string,
  rotation: Rotation,
  selectClick: (event: Event) => void,
  zoom = 1,
): TemplateResult | typeof nothing {
  switch (annot.kind.type) {
    case "stamp": {
      const display = toDisplayRect(annot.rect, rotation);
      const color = toRgba(annot.color);
      return html`
        <div
          class="annot-item annot-stamp ${selectedClass}"
          data-annot-id=${annot.id}
          data-annot-type="stamp"
          data-stamp-label=${annot.kind.label}
          style="${rectCss(display)};border-color:${color};color:${color};transform:rotate(${rotation - 6}deg);"
          @click=${selectClick}
        >
          ${
            isSafeAnnotationImageDataUrl(annot.kind.imageDataUrl)
              ? html`<img class="annot-signature-img" src=${annot.kind.imageDataUrl} alt=${annot.kind.label} draggable="false" />`
              : annot.kind.label
          }
        </div>
      `;
    }
    case "watermark": {
      const color = toRgba(annot.color, Math.max(0.05, Math.min(1, annot.kind.opacity)));
      return html`
        <div
          class="annot-item annot-watermark ${selectedClass}"
          data-annot-id=${annot.id}
          data-annot-type="watermark"
          style="left:0;top:0;width:100%;height:100%;color:${color};"
          @click=${selectClick}
        >
          <span style="transform:rotate(${annot.kind.rotationDeg + rotation}deg);">${annot.kind.text}</span>
        </div>
      `;
    }
    case "arrow": {
      const s = toDisplayPoint(annot.kind.start, rotation);
      const e = toDisplayPoint(annot.kind.end, rotation);
      const color = toRgba(annot.color);
      const markerId = `arrow-${annot.id}`;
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
              stroke-width=${Math.max(0.4, annot.kind.strokeWidth * 100).toFixed(2)}
              marker-end="url(#${markerId})"
              @click=${selectClick}
            />
          `}
        </svg>
      `;
    }
    case "cloud": {
      const display = toDisplayRect(annot.rect, rotation);
      return html`
        <div
          class="annot-item annot-cloud ${selectedClass}"
          data-annot-id=${annot.id}
          data-annot-type="cloud"
          style="${rectCss(display)};border-color:${toRgba(annot.color)};"
          @click=${selectClick}
        ></div>
      `;
    }
    case "polygon": {
      const pts = annot.kind.vertices
        .map((p) => toDisplayPoint(p, rotation))
        .map((p) => `${(p.x * 100).toFixed(2)},${(p.y * 100).toFixed(2)}`)
        .join(" ");
      const stroke = toRgba(annot.color);
      const sw = Math.max(0.4, annot.kind.strokeWidth * 100).toFixed(2);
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
            />
          `}
        </svg>
        <div
          class="annot-item annot-freetext ${selectedClass}"
          data-annot-id=${annot.id}
          data-annot-type="callout"
          style="${rectCss(display)};color:${toRgba(annot.color)};font-size:${Math.max(6, 13 * zoom).toFixed(2)}px;line-height:1.25;"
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

import {
  type Annotation,
  type AnnotationColor,
  type AnnotationPoint,
  isSafeAnnotationImageDataUrl,
  type Rotation,
} from "@vellum/core";
import { html, nothing, svg, type TemplateResult } from "lit";
import {
  type AnnotationTool,
  type DraftAnnotation,
  rectFromPoints,
  toDisplayPoint,
  toDisplayRect,
} from "../controllers/annotation-controller.js";
import { renderExtendedShape } from "./annotation-shapes.js";

export interface AnnotationLayerProps {
  pageIndex: number;
  annotations: Annotation[];
  selectedId: string | null;
  tool: AnnotationTool;
  rotation: Rotation;
  zoom?: number;
  draft: DraftAnnotation | null;
  onSelectAnnotation: (id: string | null) => void;
  onPointerStart: (pageIndex: number, displayPoint: AnnotationPoint, pressure?: number) => void;
  onPointerMove: (displayPoint: AnnotationPoint, pressure?: number) => void;
  onPointerEnd: (cancelled?: boolean) => void;
}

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

function pointerToNormalized(event: PointerEvent): AnnotationPoint {
  const target = event.currentTarget as HTMLElement;
  const bounds = target.getBoundingClientRect();
  const width = bounds.width > 0 ? bounds.width : 1;
  const height = bounds.height > 0 ? bounds.height : 1;
  return {
    x: (event.clientX - bounds.left) / width,
    y: (event.clientY - bounds.top) / height,
  };
}

function renderAnnotationItem(
  annot: Annotation,
  selected: boolean,
  rotation: Rotation,
  zoom: number,
  onSelect: (id: string) => void,
): TemplateResult | typeof nothing {
  const selectClick = (event: Event) => {
    event.stopPropagation();
    onSelect(annot.id);
  };
  const selectedClass = selected ? "selected" : "";

  switch (annot.kind.type) {
    case "highlight": {
      const quads = annot.kind.quads.length > 0 ? annot.kind.quads : [annot.rect];
      return html`${quads.map((quad) => {
        const display = toDisplayRect(quad, rotation);
        return html`
          <div
            class="annot-item annot-highlight ${selectedClass}"
            tabindex="-1"
            data-annot-id=${annot.id}
            data-annot-type="highlight"
            style="${rectCss(display)};background:${toRgba(annot.color)};"
            @click=${selectClick}
          ></div>
        `;
      })}`;
    }
    case "underline":
    case "strikeOut": {
      const quads = annot.kind.quads.length > 0 ? annot.kind.quads : [annot.rect];
      const cls = annot.kind.type === "underline" ? "annot-underline" : "annot-strikeout";
      const type = annot.kind.type;
      return html`${quads.map((quad) => {
        const display = toDisplayRect(quad, rotation);
        return html`
          <div
            class="annot-item ${cls} ${selectedClass}"
            tabindex="-1"
            data-annot-id=${annot.id}
            data-annot-type=${type}
            style="${rectCss(display)};color:${toRgba(annot.color)};"
            @click=${selectClick}
          ></div>
        `;
      })}`;
    }
    case "freeText": {
      const display = toDisplayRect(annot.rect, rotation);
      const fontPx = Math.max(6, (annot.kind.fontSize || 13) * zoom);
      return html`
        <div
          class="annot-item annot-freetext ${selectedClass}"
          data-annot-id=${annot.id}
          data-annot-type="freeText"
          style="${rectCss(display)};color:${toRgba(annot.color)};font-size:${fontPx.toFixed(2)}px;line-height:1.25;"
          @click=${selectClick}
        >
          ${annot.kind.text}
        </div>
      `;
    }
    case "rectangle": {
      const display = toDisplayRect(annot.rect, rotation);
      const rawW = annot.kind.strokeWidth;
      const borderWidth = Math.max(1.5, rawW >= 1 ? rawW : rawW * 600);
      const fill = annot.kind.fill ? `background:${toRgba(annot.kind.fill, 0.25)};` : "";
      return html`
        <div
          class="annot-item annot-rect ${selectedClass}"
          data-annot-id=${annot.id}
          data-annot-type="rectangle"
          style="${rectCss(display)};border-color:${toRgba(annot.color)};border-width:${borderWidth.toFixed(1)}px;${fill}"
          @click=${selectClick}
        ></div>
      `;
    }
    case "ink": {
      const strokeWidth = Math.max(0.4, annot.kind.strokeWidth * 100);
      return html`
        <svg
          class="annot-svg ${selectedClass}"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          data-annot-id=${annot.id}
          data-annot-type="ink"
        >
          ${annot.kind.strokes.map((stroke) => {
            const pts = stroke
              .map((p) => toDisplayPoint(p, rotation))
              .map((p) => `${(p.x * 100).toFixed(2)},${(p.y * 100).toFixed(2)}`)
              .join(" ");
            return svg`
              <polyline
                points=${pts}
                fill="none"
                stroke=${toRgba(annot.color)}
                stroke-width=${strokeWidth.toFixed(2)}
                stroke-linecap="round"
                stroke-linejoin="round"
                @click=${selectClick}
              />
            `;
          })}
        </svg>
      `;
    }
    case "note": {
      const display = toDisplayRect(annot.rect, rotation);
      return html`
        <div
          class="annot-item annot-note ${selectedClass}"
          data-annot-id=${annot.id}
          data-annot-type="note"
          data-contents=${annot.kind.contents}
          title=${annot.kind.contents}
          style=${rectCss(display)}
          @click=${selectClick}
        >
          📝
        </div>
      `;
    }
    case "signature": {
      if (!isSafeAnnotationImageDataUrl(annot.kind.imageDataUrl)) {
        return nothing;
      }
      const display = toDisplayRect(annot.rect, rotation);
      return html`
        <div
          class="annot-item annot-signature ${selectedClass}"
          data-annot-id=${annot.id}
          data-annot-type="signature"
          style=${rectCss(display)}
          @click=${selectClick}
        >
          <img
            class="annot-signature-img"
            src=${annot.kind.imageDataUrl}
            alt="Signature"
            draggable="false"
            style="transform: rotate(${rotation}deg);"
          />
        </div>
      `;
    }
    case "redact": {
      const display = toDisplayRect(annot.rect, rotation);
      return html`
        <div
          class="annot-item annot-redact ${selectedClass}"
          data-annot-id=${annot.id}
          data-annot-type="redact"
          style=${rectCss(display)}
          @click=${selectClick}
        ></div>
      `;
    }
    default:
      return renderExtendedShape(annot, selectedClass, rotation, selectClick, zoom);
  }
}

function renderDraft(draft: DraftAnnotation, rotation: Rotation): TemplateResult {
  if (draft.tool === "ink") {
    const pts = draft.points
      .map((p) => toDisplayPoint(p, rotation))
      .map((p) => `${(p.x * 100).toFixed(2)},${(p.y * 100).toFixed(2)}`)
      .join(" ");
    return html`
      <svg class="annot-svg" viewBox="0 0 100 100" preserveAspectRatio="none">
        <polyline
          points=${pts}
          fill="none"
          stroke="rgba(220, 38, 38, 0.9)"
          stroke-width="0.45"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
    `;
  }
  const rect = toDisplayRect(rectFromPoints(draft.start, draft.current), rotation);
  const draftClass =
    draft.tool === "highlight" ? "highlight" : draft.tool === "redact" ? "redact" : "";
  return html`<div class="annot-draft ${draftClass}" style=${rectCss(rect)}></div>`;
}

export function renderAnnotationLayer(props: AnnotationLayerProps): TemplateResult {
  const { pageIndex, annotations, selectedId, tool, rotation, draft } = props;
  const zoom = props.zoom ?? 1;
  const visibleAnnotations = annotations.filter((annot) => !annot.inReplyTo);
  const isDrawing = tool !== "select";

  const penPressure = (event: PointerEvent): number | undefined =>
    event.pointerType === "pen" && event.pressure > 0 ? event.pressure : undefined;

  const onPointerDown = (event: PointerEvent) => {
    if (!isDrawing) {
      return;
    }
    event.preventDefault();
    const target = event.currentTarget as HTMLElement;
    target.setPointerCapture?.(event.pointerId);
    props.onPointerStart(pageIndex, pointerToNormalized(event), penPressure(event));
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!isDrawing) {
      return;
    }
    props.onPointerMove(pointerToNormalized(event), penPressure(event));
  };

  const onPointerUp = (event: PointerEvent) => {
    if (!isDrawing) {
      return;
    }
    const target = event.currentTarget as HTMLElement;
    if (target.hasPointerCapture?.(event.pointerId)) {
      target.releasePointerCapture(event.pointerId);
    }
    props.onPointerEnd(event.type === "pointercancel");
  };

  return html`
    <div
      class="annotation-layer ${isDrawing ? "drawing" : ""}"
      part="annotation-layer"
      data-page=${pageIndex}
      data-tool=${tool}
      @pointerdown=${onPointerDown}
      @pointermove=${onPointerMove}
      @pointerup=${onPointerUp}
      @pointercancel=${onPointerUp}
    >
      ${visibleAnnotations.map((annot) =>
        renderAnnotationItem(annot, annot.id === selectedId, rotation, zoom, (id) =>
          props.onSelectAnnotation(id),
        ),
      )}
      ${draft && draft.pageIndex === pageIndex ? renderDraft(draft, rotation) : nothing}
    </div>
  `;
}

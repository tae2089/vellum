import {
  type Annotation,
  type AnnotationColor,
  type AnnotationPoint,
  hasRenderedSignature,
  isSafeAnnotationImageDataUrl,
  layoutFreeText,
  type Rotation,
  resolveStrokeWidthPt,
  type VellumUiMessages,
} from "@vellum-sdk/core";
import { html, nothing, svg, type TemplateResult } from "lit";
import {
  type AnnotationTool,
  type DraftAnnotation,
  rectFromPoints,
  toDisplayPoint,
  toDisplayRect,
} from "../controllers/annotation-controller.js";
import type { AnnotationPlacement } from "../controllers/annotation-cursor.js";
import type { AnnotationEdits } from "../controllers/annotation-edits.js";
import {
  draftInkWidth,
  markupLine,
  signatureRotation,
} from "../controllers/annotation-geometry.js";
import { penPressure, pointerToNormalized } from "../controllers/annotation-pointer.js";
import { isWorksheetComment } from "../controllers/worksheet-comment.js";
import { elementStyle, rectStyle } from "../styles/element-style.js";
import {
  cursorLabel,
  drawByKey,
  leaveCursor,
  type PageCursorProps,
  renderCursor,
  showCursor,
} from "./annotation-keyboard.js";
import {
  editByClick,
  moveByKey,
  moveHandle,
  movementLifetime,
  startMove,
  trackMove,
} from "./annotation-movement.js";
import { renderExtendedShape } from "./annotation-shapes.js";

export interface AnnotationLayerProps extends PageCursorProps {
  mimeType?: string;
  pageIndex: number;
  pageRotation?: Rotation;
  pageWidth: number;
  pageHeight: number;
  annotations: Annotation[];
  edits?: AnnotationEdits;
  messages?: VellumUiMessages;
  selectedId: string | null;
  tool: AnnotationTool;
  rotation: Rotation;
  zoom?: number;
  draft: DraftAnnotation | null;
  onSelectAnnotation: (id: string | null) => void;
  onPointerStart: (
    pageIndex: number,
    point: AnnotationPoint,
    pressure: number | undefined,
    pointerId: number,
    pointerType: string,
    onPlaced?: AnnotationPlacement,
  ) => boolean | undefined;
  onPointerMove: (point: AnnotationPoint, pressure: number | undefined, pointerId: number) => void;
  onPointerEnd: (cancelled: boolean, pointerId: number, onPlaced?: AnnotationPlacement) => void;
}

function toRgba(color: AnnotationColor, alphaOverride?: number): string {
  const alpha = alphaOverride ?? color.a / 255;
  return `rgba(${color.r}, ${color.g}, ${color.b}, ${alpha.toFixed(2)})`;
}

function renderInk(
  props: AnnotationLayerProps,
  strokes: AnnotationPoint[][],
  strokeWidth: number,
  color: string,
  mark?: { id: string; selectedClass: string; select: (event: Event) => void },
) {
  const { rotation, pageWidth, pageHeight, zoom = 1 } = props;
  const swapped = rotation === 90 || rotation === 270;
  // Match the displayed page's aspect ratio so a tap stays round at every zoom.
  const width = Math.max(1, Math.round((swapped ? pageHeight : pageWidth) * zoom));
  const height = Math.max(1, Math.round((swapped ? pageWidth : pageHeight) * zoom));
  const diameter = resolveStrokeWidthPt(strokeWidth, pageWidth) * zoom;
  return html`
    <svg
      class="annot-svg ${mark?.selectedClass ?? ""}"
      viewBox=${`0 0 ${width} ${height}`}
      data-annot-id=${mark?.id ?? nothing}
      data-annot-type=${mark ? "ink" : nothing}
    >
      ${strokes.map((stroke) => {
        if (!stroke.length) return nothing;
        if (stroke.length === 1) {
          const p = toDisplayPoint(stroke[0], rotation);
          return svg`<circle cx=${p.x * width} cy=${p.y * height} r=${diameter / 2}
            fill=${color} pointer-events=${mark ? "fill" : "none"} cursor="pointer"
            @click=${mark?.select ?? nothing} />`;
        }
        const points = stroke
          .map((point) => {
            const p = toDisplayPoint(point, rotation);
            return `${(p.x * width).toFixed(2)},${(p.y * height).toFixed(2)}`;
          })
          .join(" ");
        return svg`<polyline points=${points} fill="none" stroke=${color}
          stroke-width=${diameter} stroke-linecap="round" stroke-linejoin="round"
          @click=${mark?.select ?? nothing} />`;
      })}
    </svg>
  `;
}

function signatureImageStyle(annot: Annotation, props: AnnotationLayerProps) {
  const { angle, swapped } = signatureRotation(props.rotation, props.pageRotation);
  return {
    visibility: hasRenderedSignature(annot) ? "hidden" : undefined,
    width: swapped ? "100cqh" : undefined,
    height: swapped ? "100cqw" : undefined,
    transform: `rotate(${angle}deg)`,
  };
}

function renderNote(
  annot: Annotation,
  props: AnnotationLayerProps,
  contents: string,
  selectedClass: string,
  selectClick: (event: Event) => void,
) {
  const { pageWidth, pageHeight, rotation } = props;
  const cell = isWorksheetComment(annot, props.mimeType);
  const rect = annot.rect;
  const width = Math.min(rect.width, 12 / pageWidth);
  const height = Math.min(rect.height, 12 / pageHeight);
  const display = toDisplayRect(
    cell ? { x: rect.x + rect.width - width, y: rect.y, width, height } : rect,
    rotation,
  );
  return html`
        <div
          class="annot-item ${cell ? "annot-cell-comment" : "annot-note"} ${selectedClass}"
          data-annot-id=${annot.id}
          data-annot-type="note"
          data-contents=${contents}
          title=${contents}
          ${elementStyle(rectStyle(display))}
          @click=${selectClick}
        >
          ${cell ? nothing : "📝"}
        </div>
      `;
}

function renderAnnotationItem(
  annot: Annotation,
  props: AnnotationLayerProps,
): TemplateResult | typeof nothing {
  const { pageWidth, pageHeight, zoom = 1, rotation } = props;
  const selectClick = (event: Event) => {
    event.stopPropagation();
    props.onSelectAnnotation(annot.id);
  };
  const selectedClass = annot.id === props.selectedId ? "selected" : "";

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
            ${elementStyle({ ...rectStyle(display), background: toRgba(annot.color) })}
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
      const { vertical, offset, thickness } = markupLine(type, rotation, zoom);
      return html`${quads.map((quad) => {
        const display = toDisplayRect(quad, rotation);
        return html`
          <div
            class="annot-item ${cls} ${selectedClass}"
            tabindex="-1"
            data-annot-id=${annot.id}
            data-annot-type=${type}
            ${elementStyle({
              ...rectStyle(display),
              color: toRgba(annot.color),
              "flex-direction": vertical ? "row" : "column",
              "justify-content":
                offset === 0.5 ? "center" : offset === 0 ? "flex-start" : "flex-end",
              "--markup-thickness": `${thickness}px`,
            })}
            @click=${selectClick}
          ></div>
        `;
      })}`;
    }
    case "freeText": {
      const display = toDisplayRect(annot.rect, rotation);
      const layout = layoutFreeText(
        annot.kind.text,
        pageWidth * annot.rect.width,
        annot.kind.fontSize,
      );
      return html`
        <div
          class="annot-item annot-freetext ${selectedClass}"
          data-annot-id=${annot.id}
          data-annot-type="freeText"
          ${elementStyle({
            left: `${(display.x + display.width / 2) * 100}%`,
            top: `${(display.y + display.height / 2) * 100}%`,
            width: `${pageWidth * annot.rect.width * zoom}px`,
            height: `${pageHeight * annot.rect.height * zoom}px`,
            transform: `translate(-50%, -50%) rotate(${rotation}deg)`,
            color: toRgba(annot.color),
            "font-size": `${(layout.size * zoom).toFixed(2)}px`,
            padding: `${Math.max(0, layout.insetY * zoom - 1)}px ${Math.max(0, layout.insetX * zoom - 1)}px`,
          })}
          @click=${selectClick}
        >${layout.lines.join("\n")}</div>
      `;
    }
    case "rectangle": {
      const display = toDisplayRect(annot.rect, rotation);
      const borderWidth = Math.max(
        1.5,
        resolveStrokeWidthPt(annot.kind.strokeWidth, pageWidth) * zoom,
      );
      return html`
        <div
          class="annot-item annot-rect ${selectedClass}"
          data-annot-id=${annot.id}
          data-annot-type="rectangle"
          ${elementStyle({
            ...rectStyle(display),
            "border-color": toRgba(annot.color),
            "border-width": `${borderWidth.toFixed(1)}px`,
            background: annot.kind.fill ? toRgba(annot.kind.fill, 0.25) : undefined,
          })}
          @click=${selectClick}
        ></div>
      `;
    }
    case "ink": {
      return renderInk(props, annot.kind.strokes, annot.kind.strokeWidth, toRgba(annot.color), {
        id: annot.id,
        selectedClass,
        select: selectClick,
      });
    }
    case "note": {
      return renderNote(annot, props, annot.kind.contents, selectedClass, selectClick);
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
          ${elementStyle(rectStyle(display))}
          @click=${selectClick}
        >
          <img
            class="annot-signature-img"
            src=${annot.kind.imageDataUrl}
            alt=${props.messages?.sigImageAlt ?? "Signature"}
            draggable="false"
            ${elementStyle(signatureImageStyle(annot, props))}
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
          ${elementStyle(rectStyle(display))}
          @click=${selectClick}
        ></div>
      `;
    }
    default:
      return renderExtendedShape(annot, selectedClass, rotation, selectClick, zoom, {
        width: pageWidth,
        height: pageHeight,
      });
  }
}

function renderDraft(draft: DraftAnnotation, props: AnnotationLayerProps): TemplateResult {
  if (draft.tool === "ink") {
    return renderInk(
      props,
      [draft.points],
      draftInkWidth(draft.pressures),
      "rgba(220, 38, 38, 0.9)",
    );
  }
  const rect = toDisplayRect(rectFromPoints(draft.start, draft.current), props.rotation);
  const draftClass =
    draft.tool === "highlight" ? "highlight" : draft.tool === "redact" ? "redact" : "";
  return html`<div class="annot-draft ${draftClass}" ${elementStyle(rectStyle(rect))}></div>`;
}

export function renderAnnotationLayer(props: AnnotationLayerProps): TemplateResult {
  const { pageIndex, annotations, tool, draft } = props;
  const visibleAnnotations = annotations.filter((annot) => !annot.inReplyTo);
  const isDrawing = tool !== "select";

  const onPointerDown = (event: PointerEvent) => {
    if (!isDrawing) return startMove(event, props);
    if (tool === "ink" && event.button !== 0) return;
    event.preventDefault();
    props.cursor?.hide();
    const target = event.currentTarget as HTMLElement;
    const drawing = props.onPointerStart(
      pageIndex,
      pointerToNormalized(event),
      penPressure(event),
      event.pointerId,
      event.pointerType,
    );
    // Synthetic pointer events have no native pointer to capture.
    if (drawing && event.isTrusted) target.setPointerCapture?.(event.pointerId);
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!isDrawing) return trackMove(event, props);
    props.onPointerMove(pointerToNormalized(event), penPressure(event), event.pointerId);
  };

  const onPointerEnd = (event: PointerEvent) => {
    if (!isDrawing) return trackMove(event, props);
    // Browsers release capture automatically after pointerup or pointercancel.
    props.onPointerEnd(event.type !== "pointerup", event.pointerId);
  };

  const label = cursorLabel(props);
  return html`
    <div
      class="annotation-layer ${isDrawing ? "drawing" : ""}"
      part="annotation-layer"
      data-page=${pageIndex}
      data-tool=${tool}
      tabindex=${label && props.isCurrentPage ? "0" : "-1"}
      role=${label ? "application" : nothing}
      aria-label=${label ?? nothing}
      ${movementLifetime(props)}
      @dblclick=${(event: MouseEvent) => editByClick(event, props)}
      @keydown=${(event: KeyboardEvent) =>
        isDrawing ? drawByKey(event, props) : moveByKey(event, props)}
      @focus=${(event: FocusEvent) => showCursor(event, props)}
      @blur=${(event: FocusEvent) => leaveCursor(event, props)}
      @pointerdown=${onPointerDown}
      @pointermove=${onPointerMove}
      @pointerup=${onPointerEnd}
      @pointercancel=${onPointerEnd}
      @lostpointercapture=${onPointerEnd}
    >
      ${visibleAnnotations.map((annot) => renderAnnotationItem(annot, props))}
      ${moveHandle(props)}
      ${draft && draft.pageIndex === pageIndex ? renderDraft(draft, props) : nothing}
      ${renderCursor(props)}
    </div>
  `;
}

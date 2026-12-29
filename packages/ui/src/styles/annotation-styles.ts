import { css } from "lit";
import { annotationEditStyles } from "./annotation-edit-styles.js";
import { formLayerStyles } from "./form-layer-styles.js";
export const annotationStyles = css`
  ${annotationEditStyles}
  ${formLayerStyles}
  .annotation-layer {
    position: absolute;
    inset: 0;
    pointer-events: none;
    z-index: 4;
    touch-action: none;
  }

  .annotation-layer.drawing {
    pointer-events: auto;
    cursor: crosshair;
  }

  .annot-item {
    position: absolute;
    box-sizing: border-box;
    pointer-events: auto;
    cursor: pointer;
  }

  .annot-item.selected {
    outline: 2px dashed var(--vellum-accent);
    outline-offset: 2px;
  }
  .text-layer ~ .annotation-layer[data-tool="select"]
    :is(.annot-highlight, .annot-underline, .annot-strikeout) { pointer-events: none; }

  .annot-highlight {
    border-radius: 2px;
    mix-blend-mode: multiply;
  }

  .annot-rect {
    border-style: solid;
    border-radius: 2px;
    background: transparent;
  }

  .annot-svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    overflow: visible;
    pointer-events: none;
  }

  .annot-svg polyline {
    pointer-events: stroke;
    cursor: pointer;
  }

  .annot-svg.selected :is(polyline, circle) {
    filter: drop-shadow(0 0 2px #2563eb);
  }

  .annot-note {
    display: flex;
    align-items: center;
    justify-content: center;
    min-width: 22px;
    min-height: 22px;
    border-radius: 6px;
    border: 1px solid rgba(180, 83, 9, 0.7);
    background: #fef3c7;
    color: #92400e;
    font-size: 12px;
    box-shadow: 0 2px 6px rgba(15, 23, 42, 0.2);
  }

  .annot-draft {
    position: absolute;
    box-sizing: border-box;
    pointer-events: none;
    border: 1px dashed #2563eb;
    background: rgba(37, 99, 235, 0.14);
  }

  .annot-draft.highlight {
    border-color: rgba(202, 138, 4, 0.9);
    background: rgba(250, 204, 21, 0.42);
  }

  .annot-signature {
    container-type: size;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .annot-signature > img { flex: none; object-fit: fill; }

  .annot-signature-img {
    width: 100%;
    height: 100%;
    object-fit: contain;
    pointer-events: none;
  }

  .annot-redact, .annot-draft.redact {
    border: 2px dashed var(--vellum-redaction-outline, #ef4444);
    background: color-mix(in srgb, var(--vellum-redaction-fill, #000) 22%, transparent);
    border-radius: 2px;
  }

  .annot-draft.redact {
    background: color-mix(in srgb, var(--vellum-redaction-fill, #000) 28%, transparent);
  }

  .danger-btn:not(:disabled) {
    border-color: #dc2626;
    color: #dc2626;
    font-weight: 600;
  }

  .danger-btn:hover:not(:disabled) {
    background: rgba(220, 38, 38, 0.1);
    border-color: #b91c1c;
    color: #b91c1c;
  }

  .annot-underline, .annot-strikeout {
    display: flex;
    direction: ltr;
  }

  .annot-underline::after, .annot-strikeout::after {
    content: "";
    flex: 0 1 var(--markup-thickness);
    background: currentColor;
  }


  .annot-stamp {
    display: flex;
    align-items: center;
    justify-content: center;
    border: 2.5px solid currentColor;
    border-radius: 4px;
    font-weight: 800;
    font-size: 13px;
    letter-spacing: 0.08em;
    background: rgba(255, 255, 255, 0.72);
  }

  .annot-watermark {
    container-type: size;
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;
    font: 700 1em/1 Helvetica, Arial, "Noto Sans KR", "Apple SD Gothic Neo", sans-serif;
    white-space: nowrap;
    user-select: none;
  }

  .annot-cloud {
    border: 2.5px dashed currentColor;
    border-radius: 12px;
  }

  .annot-freetext[data-annot-type="freeText"] {
    white-space: pre;
    font-family: Helvetica, Arial, "Noto Sans KR", "Apple SD Gothic Neo", sans-serif;
  }
  .annot-freetext {
    padding: 2px 4px;
    font-size: 13px;
    line-height: 1.25;
    background: rgba(255, 255, 255, 0.85);
    border: 1px solid rgba(100, 116, 139, 0.45);
    border-radius: 3px;
    overflow: hidden;
  }

  .active-toggle {
    border-color: var(--vellum-accent);
    background: var(--vellum-accent-soft);
    color: var(--vellum-accent);
    font-weight: 600;
  }

  .sig-badge {
    height: 24px;
    padding: 0 8px;
    font-size: 11px;
    font-weight: 600;
  }

  .sig-badge.ok {
    color: #15803d;
    border-color: rgba(22, 163, 74, 0.45);
    background: rgba(220, 252, 231, 0.7);
  }

  .sig-badge.warn {
    color: #b45309;
    border-color: rgba(217, 119, 6, 0.5);
    background: rgba(254, 243, 199, 0.85);
  }

  .sig-panel {
    position: relative;
    padding: 10px 12px;
    background: var(--vellum-surface);
    border-bottom: 1px solid var(--vellum-border);
    display: flex;
    flex-direction: column;
    gap: 8px;
    flex-shrink: 0;
  }

  .sig-panel-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .sig-panel-list {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .sig-item {
    padding: 8px 10px;
    border-radius: 6px;
    border: 1px solid var(--vellum-border);
    background: var(--vellum-surface-alt);
    font-size: 12px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .sig-item-title {
    font-weight: 600;
  }

  .sig-item-meta {
    display: flex;
    gap: 12px;
    color: var(--vellum-text-muted);
    font-size: 11px;
  }

  .sig-digest {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    word-break: break-all;
  }
`;

import { css } from "lit";
export const annotationEditStyles = css`
  .annotation-dialog {
    width:min(390px,calc(100vw - 56px));
    box-sizing:border-box;
    padding:22px;
    border:1px solid var(--vellum-border);
    color:var(--vellum-text);
    background:var(--vellum-surface);
    box-shadow:var(--vellum-shadow);
    border-radius:14px;
  }
  .annotation-dialog::backdrop {background:rgba(15,23,42,.42)}
  .annotation-dialog h2 {margin:0 0 18px;font-size:18px}
  .annotation-dialog label {display:block;font-size:13px;font-weight:600}
  .annotation-dialog fieldset {border:0;padding:0;margin:16px 0 0;font-size:13px}
  .annotation-dialog legend {padding:0;font-weight:600}
  .annotation-dialog fieldset label {display:flex;align-items:center;gap:7px;margin-top:8px;font-weight:400}
  .annotation-dialog .range-label {margin-top:16px}
  .annotation-dialog .color-row {display:flex;align-items:center;justify-content:space-between;margin-top:14px}
  .annotation-dialog input[type="color"] {width:40px;height:28px;padding:2px;border:1px solid var(--vellum-border);border-radius:6px;background:var(--vellum-surface);cursor:pointer}
  .annotation-dialog input[type="range"] {display:block;width:100%;margin:7px 0 0;accent-color:var(--vellum-accent)}
  .annotation-dialog input[type="radio"] {margin:0;accent-color:var(--vellum-accent)}
  .annotation-dialog :is(textarea,input[type="text"]) {
    display:block;
    box-sizing:border-box;
    width:100%;
    margin:7px 0 0;
    padding:10px;
    border:1px solid var(--vellum-border);
    resize:vertical;
    border-radius:7px;
    background:var(--vellum-surface-alt);
    color:inherit;
    font-family:inherit;
    font-weight:400;
    font-size:14px;
    line-height:1.5;
    user-select:text;
  }
  .annotation-dialog :is(textarea,input[type="text"]):focus {outline:2px solid var(--vellum-accent);outline-offset:1px}
  .annotation-dialog [role="alert"] {margin-top:10px;line-height:1.5}
  .annotation-dialog footer {display:flex;justify-content:flex-end;gap:8px;margin-top:18px}
  .annotation-dialog button {padding:0 14px;height:34px;font-weight:600;font-size:13px}
  .annotation-dialog button[type="submit"] {
    background:var(--vellum-accent);
    border-color:var(--vellum-accent);
    color:var(--vellum-surface);
  }
  .annotation-dialog button[type="submit"]:hover:not(:disabled) {filter:brightness(.92);color:var(--vellum-surface)}
  .annotation-layer[data-tool="select"] .annot-item.selected {cursor:move}
  .annotation-layer:focus {outline:none}
  .annotation-layer .annotation-move {
    position:absolute;
    width:24px;
    height:24px;
    padding:0;
    border-radius:50%;
    background:var(--vellum-surface);
    border:1px solid var(--vellum-accent);
    color:var(--vellum-accent);
    box-shadow:0 1px 4px rgb(0 0 0/.15);
    pointer-events:auto;
    touch-action:none;
    cursor:move;
  }
  .annotation-layer .annotation-move:focus-visible {outline:2px solid var(--vellum-accent);outline-offset:2px}
  .annotation-layer .annotation-resize {
    position:absolute;
    width:10px;
    height:10px;
    padding:0;
    border:1.5px solid var(--vellum-accent);
    border-radius:999px;
    background:var(--vellum-surface);
    box-shadow:0 1px 3px rgb(0 0 0/.2);
    pointer-events:auto;
    touch-action:none;
    cursor:nwse-resize;
    z-index:8;
  }
  .annotation-layer .annotation-resize:focus-visible {outline:2px solid var(--vellum-accent);outline-offset:2px}
  .annotation-layer .annotation-rotate {
    position:absolute;
    width:20px;
    height:20px;
    padding:0;
    display:grid;
    place-items:center;
    border:1.5px solid var(--vellum-accent);
    border-radius:999px;
    background:var(--vellum-surface);
    color:var(--vellum-accent);
    box-shadow:0 1px 3px rgb(0 0 0/.2);
    pointer-events:auto;
    touch-action:none;
    cursor:grab;
    z-index:8;
  }
  .annotation-layer .annotation-rotate:active {cursor:grabbing}
  .annotation-layer .annotation-rotate:focus-visible {outline:2px solid var(--vellum-accent);outline-offset:2px}
  .stamp-rotation-field {
    display:inline-flex;
    align-items:center;
    gap:2px;
    font-size:12px;
    color:var(--vellum-text-muted);
  }
  .stamp-rotation-input {
    width:48px;
    height:30px;
    padding:0 4px;
    border:1px solid var(--vellum-border);
    border-radius:6px;
    background:var(--vellum-surface);
    color:var(--vellum-text);
    font-size:12px;
    text-align:right;
  }
  .stamp-custom-input {
    height:30px;
    width:130px;
    padding:0 8px;
    border:1px solid var(--vellum-border);
    border-radius:6px;
    background:var(--vellum-surface);
    color:var(--vellum-text);
    font-size:12px;
  }
  .stamp-custom-color {
    width:30px;
    height:30px;
    padding:2px;
    border:1px solid var(--vellum-border);
    border-radius:6px;
    background:var(--vellum-surface);
    cursor:pointer;
  }
  .stamp-upload-btn {
    display:inline-flex;
    align-items:center;
    cursor:pointer;
  }
  .annotation-layer .annotation-ghost {
    position:absolute;
    box-sizing:border-box;
    pointer-events:none;
    border:2px dashed var(--vellum-accent);
    background:color-mix(in srgb, var(--vellum-accent) 10%,transparent);
  }
  .annotation-layer .annotation-snap-guide {
    position:absolute;
    pointer-events:none;
    z-index:9;
    background:var(--vellum-accent);
    opacity:0.85;
  }
  .annotation-layer .annotation-snap-guide[data-snap-guide="x"] {
    top:0;
    bottom:0;
    width:1px;
  }
  .annotation-layer .annotation-snap-guide[data-snap-guide="y"] {
    left:0;
    right:0;
    height:1px;
  }
  .annotation-cursor {
    position:absolute;
    width:24px;
    height:24px;
    margin:-12px 0 0 -12px;
    pointer-events:none;
  }
  .annotation-layer:not(:focus) .annotation-cursor {display:none}
  .annotation-cursor::before,.annotation-cursor::after {
    content:"";
    position:absolute;
    background:var(--vellum-accent);
    box-shadow:0 0 0 1px var(--vellum-surface);
  }
  .annotation-cursor::before {left:0;top:11px;width:24px;height:2px}
  .annotation-cursor::after {left:11px;top:0;width:2px;height:24px}
  @media (forced-colors:active) {
    .annotation-cursor::before,.annotation-cursor::after {
      background:CanvasText;
      outline:1px solid Canvas;
    }
  }
  .annotation-cursor-hint {
    position:absolute;
    padding:5px 9px;
    border:1px solid var(--vellum-border);
    border-radius:7px;
    color:var(--vellum-text);
    background:var(--vellum-surface);
    box-shadow:var(--vellum-shadow);
    font-size:12px;
    white-space:nowrap;
  }
  .annotation-cursor-hint.after {left:28px}
  .annotation-cursor-hint.before {right:28px}
  .annotation-cursor-hint.below {top:28px}
  .annotation-cursor-hint.above {bottom:28px}
`;

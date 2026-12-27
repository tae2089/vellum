import { css } from "lit";
export const annotationEditStyles = css`
  .annotation-editor {
    width:min(390px,calc(100vw - 56px));
    box-sizing:border-box;
    padding:22px;
    border:1px solid var(--vellum-border);
    color:var(--vellum-text);
    background:var(--vellum-surface);
    box-shadow:var(--vellum-shadow);
    border-radius:14px;
  }
  .annotation-editor::backdrop {background:rgba(15,23,42,.42)}
  .annotation-editor h2 {margin:0 0 18px;font-size:18px}
  .annotation-editor label {display:block;font-size:13px;font-weight:600}
  .annotation-editor textarea {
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
  .annotation-editor textarea:focus {outline:2px solid var(--vellum-accent);outline-offset:1px}
  .annotation-editor [role="alert"] {margin-top:10px;line-height:1.5}
  .annotation-editor footer {display:flex;justify-content:flex-end;gap:8px;margin-top:18px}
  .annotation-editor button {padding:0 14px;height:34px;font-weight:600;font-size:13px}
  .annotation-editor button[type="submit"] {
    background:var(--vellum-accent);
    border-color:var(--vellum-accent);
    color:var(--vellum-surface);
  }
  .annotation-editor button[type="submit"]:hover:not(:disabled) {filter:brightness(.92);color:var(--vellum-surface)}
  .annotation-layer[data-tool="select"] .annot-item.selected {cursor:move}
  .annotation-layer:focus {outline:none}
  .annotation-layer .annotation-move {
    position:absolute;
    width:24px;
    height:24px;
    padding:0;
    z-index:1;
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
  .annotation-layer .annotation-ghost {
    position:absolute;
    box-sizing:border-box;
    pointer-events:none;
    border:2px dashed var(--vellum-accent);
    background:color-mix(in srgb, var(--vellum-accent) 10%,transparent);
  }
`;

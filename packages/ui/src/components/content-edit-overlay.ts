import {
  type ContentEditCommand,
  ContentEditHistory,
  getMessages,
  type NormalizedRect,
  type PdfImageObjectInfo,
  type PdfTextObjectInfo,
  type VellumLocale,
} from "@vellum/core";
import { css, html, LitElement, nothing, type TemplateResult } from "lit";
import { renderReflowPreview } from "./content-edit-reflow.js";

/** Direct assignments without a page are supported only for unambiguous objects. */
export type SelectedContentTarget =
  | { kind: "text"; pageIndex?: number; objectIndex: number }
  | { kind: "image"; pageIndex?: number; objectIndex: number }
  | null;

type Address = Pick<ContentEditCommand, "pageIndex" | "objectIndex">;

function matches(a: Address, b: Address): boolean {
  return a.pageIndex === b.pageIndex && a.objectIndex === b.objectIndex;
}

export class VellumContentEditOverlayElement extends LitElement {
  static properties = {
    textObjects: { attribute: false },
    imageObjects: { attribute: false },
    locale: { type: String },
    reflowMaxWidthPts: { type: Number },
    selected: { state: true },
    draftText: { state: true },
    draftRect: { state: true },
    canUndo: { state: true },
    canRedo: { state: true },
  };

  static styles = css`
    :host {
      display: block;
      position: relative;
      font-family: system-ui, -apple-system, sans-serif;
    }
    .canvas-overlay {
      position: relative;
      width: 100%;
      min-height: 220px;
      background: rgba(248, 250, 252, 0.72);
      border: 1px dashed #94a3b8;
      border-radius: 8px;
      overflow: hidden;
    }
    .obj-box {
      position: absolute;
      border: 1.5px dashed #3b82f6;
      background: rgba(59, 130, 246, 0.08);
      cursor: pointer;
      box-sizing: border-box;
    }
    .obj-box.image {
      border-color: #10b981;
      background: rgba(16, 185, 129, 0.08);
    }
    .obj-box[data-selected="true"] {
      border-style: solid;
      border-width: 2px;
    }
    .inspector {
      margin-top: 8px;
      padding: 10px;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      background: #ffffff;
      color: #0f172a;
      display: grid;
      gap: 8px;
      font-size: 12px;
    }
    .row {
      display: flex;
      gap: 6px;
      align-items: center;
      flex-wrap: wrap;
    }
    .coords {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 6px;
    }
    [data-reflow-notice] {
      margin: 0;
      padding: 9px 12px;
      border-inline-start: 3px solid #b45309;
      background: #fffbeb;
      color: #78350f;
      line-height: 1.55;
      overflow-wrap: anywhere;
    }
    [data-editor="text"] input {
      flex: 1 1 150px;
      min-width: 0;
    }
    input {
      padding: 4px 6px;
      border: 1px solid #cbd5e1;
      border-radius: 5px;
      font-size: 12px;
    }
    button {
      padding: 4px 9px;
      border-radius: 6px;
      border: 1px solid #cbd5e1;
      background: #f8fafc;
      font-size: 12px;
      cursor: pointer;
    }
    button.primary {
      background: #2563eb;
      border-color: #2563eb;
      color: #ffffff;
    }
    button:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }
  `;

  readonly history = new ContentEditHistory();
  textObjects: PdfTextObjectInfo[] = [];
  imageObjects: PdfImageObjectInfo[] = [];
  locale: VellumLocale = "en";
  reflowMaxWidthPts = 240;
  private target: (SelectedContentTarget & Address) | null = null;
  draftText = "";
  draftRect: NormalizedRect = { left: 0, top: 0, width: 0.2, height: 0.1 };
  canUndo = false;
  canRedo = false;

  selectText(obj: PdfTextObjectInfo): void {
    this.selected = { kind: "text", pageIndex: obj.pageIndex, objectIndex: obj.objectIndex };
    this.draftText = obj.text;
  }

  selectImage(obj: PdfImageObjectInfo): void {
    this.selected = { kind: "image", pageIndex: obj.pageIndex, objectIndex: obj.objectIndex };
    this.draftRect = { ...obj.rect };
  }

  get selected(): SelectedContentTarget {
    return this.target;
  }

  set selected(value: SelectedContentTarget) {
    // Resolve once so swapping to a different page cannot redirect an existing draft.
    this.target = this.resolveTarget(value);
  }

  private resolveTarget(selected: SelectedContentTarget) {
    if (!selected) return null;
    const { pageIndex, objectIndex } = selected;
    if (pageIndex !== undefined) return { ...selected, pageIndex };
    const items = selected.kind === "text" ? this.textObjects : this.imageObjects;
    const candidates = items.filter((obj) => obj.objectIndex === objectIndex);
    const [only] = candidates;
    return only && candidates.length === 1 ? { ...selected, pageIndex: only.pageIndex } : null;
  }

  applyTextEdit(): void {
    const target = this.target;
    if (target?.kind !== "text") return;
    const obj = this.textObjects.find((t) => matches(t, target));
    if (!obj) return;
    this.updateContent(
      {
        kind: "replace-text",
        pageIndex: obj.pageIndex,
        objectIndex: obj.objectIndex,
        before: obj.text,
        after: this.draftText,
      },
      "text",
    );
  }

  applyImageTransform(): void {
    const target = this.target;
    if (target?.kind !== "image") return;
    const obj = this.imageObjects.find((i) => matches(i, target));
    if (!obj) return;
    this.updateContent(
      {
        kind: "transform-image",
        pageIndex: obj.pageIndex,
        objectIndex: obj.objectIndex,
        before: { ...obj.rect },
        after: { ...this.draftRect },
      },
      "image",
    );
  }

  /** Reindexes cached text/image objects, selection, and history after a fallback replacement (#419). */
  applyObjectReindex(pageIndex: number, oldIndex: number, newIndex: number): void {
    if (oldIndex === newIndex) return;
    const shift = (idx: number): number => {
      if (idx === oldIndex) return newIndex;
      if (oldIndex < newIndex && idx > oldIndex && idx <= newIndex) return idx - 1;
      if (newIndex < oldIndex && idx >= newIndex && idx < oldIndex) return idx + 1;
      return idx;
    };
    this.history.remapObjectIndex(pageIndex, oldIndex, newIndex);
    const selected = this.target;
    this.textObjects = this.textObjects.map((t) =>
      t.pageIndex === pageIndex ? { ...t, objectIndex: shift(t.objectIndex) } : t,
    );
    this.imageObjects = this.imageObjects.map((img) =>
      img.pageIndex === pageIndex ? { ...img, objectIndex: shift(img.objectIndex) } : img,
    );
    this.selected =
      selected?.pageIndex === pageIndex
        ? { ...selected, objectIndex: shift(selected.objectIndex) }
        : selected;
  }

  undo(): void {
    const cmd = this.history.undo();
    if (cmd) this.updateContent(cmd, "undo");
  }

  redo(): void {
    const cmd = this.history.redo();
    if (cmd) this.updateContent(cmd, "redo");
  }

  private updateContent(cmd: ContentEditCommand, action: "text" | "image" | "undo" | "redo"): void {
    if (action === "text" || action === "image") this.history.push(cmd);
    this.syncHistoryState();
    const selected = this.target;
    const value = action === "undo" ? "before" : "after";
    if (cmd.kind === "replace-text") {
      this.textObjects = this.textObjects.map((t) =>
        matches(t, cmd) ? { ...t, text: cmd[value] } : t,
      );
      if (selected?.kind === "text" && matches(selected, cmd)) this.draftText = cmd[value];
    } else {
      this.imageObjects = this.imageObjects.map((i) =>
        matches(i, cmd) ? { ...i, rect: { ...cmd[value] } } : i,
      );
      if (selected?.kind === "image" && matches(selected, cmd)) this.draftRect = { ...cmd[value] };
    }
    this.dispatchEvent(
      new CustomEvent(`vellum-content-edit-${action}`, {
        detail: cmd,
        bubbles: true,
        composed: true,
      }),
    );
  }

  private syncHistoryState(): void {
    const st = this.history.getState();
    this.canUndo = st.canUndo;
    this.canRedo = st.canRedo;
  }

  private rectStyle(rect: NormalizedRect): string {
    return `left:${rect.left * 100}%;top:${rect.top * 100}%;width:${rect.width * 100}%;height:${rect.height * 100}%;`;
  }

  protected render(): TemplateResult {
    const selected = this.target;
    const ui = getMessages(this.locale).ui;
    return html`
      <div class="canvas-overlay" role="region" aria-label=${ui.contentEditOverlayLabel}>
        ${this.textObjects.map(
          (t) => html`
            <button
              type="button"
              class="obj-box text"
              data-text-obj=${t.objectIndex}
              data-page-index=${t.pageIndex}
              data-selected=${selected?.kind === "text" && matches(selected, t) ? "true" : "false"}
              style=${this.rectStyle(t.rect)}
              title=${t.text}
              @click=${() => this.selectText(t)}
            ></button>
          `,
        )}
        ${this.imageObjects.map(
          (img) => html`
            <button
              type="button"
              class="obj-box image"
              data-image-obj=${img.objectIndex}
              data-page-index=${img.pageIndex}
              data-selected=${selected?.kind === "image" && matches(selected, img) ? "true" : "false"}
              style=${this.rectStyle(img.rect)}
              title="Image ${img.pixelWidth}x${img.pixelHeight}"
              @click=${() => this.selectImage(img)}
            ></button>
          `,
        )}
      </div>
      <div class="inspector">
        <div class="row">
          <button type="button" data-action="edit-undo" ?disabled=${!this.canUndo} @click=${this.undo}>${ui.undo}</button>
          <button type="button" data-action="edit-redo" ?disabled=${!this.canRedo} @click=${this.redo}>${ui.redo}</button>
        </div>
        ${
          selected?.kind === "text"
            ? html`
                <p role="status" id="reflow-notice" data-reflow-notice>${ui.contentEditSingleLineNotice}</p>
                <div class="row" data-editor="text">
                  <input
                    type="text"
                    aria-label=${ui.contentEditTextLabel}
                    aria-describedby="reflow-notice"
                    .value=${this.draftText}
                    @input=${(e: Event) => {
                      this.draftText = (e.target as HTMLInputElement).value;
                    }}
                  />
                  <button type="button" class="primary" data-action="apply-text" aria-describedby="reflow-notice" @click=${this.applyTextEdit}>${ui.contentEditApplyText}</button>
                </div>
                ${renderReflowPreview(this.draftText, this.reflowMaxWidthPts, this.locale)}
              `
            : nothing
        }
        ${
          selected?.kind === "image"
            ? html`
                <div class="coords" data-editor="image">
                  <input type="number" step="0.01" .value=${String(this.draftRect.left)} @change=${(
                    e: Event,
                  ) => {
                    this.draftRect = {
                      ...this.draftRect,
                      left: Number((e.target as HTMLInputElement).value),
                    };
                  }} />
                  <input type="number" step="0.01" .value=${String(this.draftRect.top)} @change=${(
                    e: Event,
                  ) => {
                    this.draftRect = {
                      ...this.draftRect,
                      top: Number((e.target as HTMLInputElement).value),
                    };
                  }} />
                  <input type="number" step="0.01" .value=${String(this.draftRect.width)} @change=${(
                    e: Event,
                  ) => {
                    this.draftRect = {
                      ...this.draftRect,
                      width: Number((e.target as HTMLInputElement).value),
                    };
                  }} />
                  <input type="number" step="0.01" .value=${String(this.draftRect.height)} @change=${(
                    e: Event,
                  ) => {
                    this.draftRect = {
                      ...this.draftRect,
                      height: Number((e.target as HTMLInputElement).value),
                    };
                  }} />
                </div>
                <button type="button" class="primary" data-action="apply-image" @click=${this.applyImageTransform}>Apply Image</button>
              `
            : nothing
        }
      </div>
    `;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("vellum-content-edit-overlay")) {
  customElements.define("vellum-content-edit-overlay", VellumContentEditOverlayElement);
}

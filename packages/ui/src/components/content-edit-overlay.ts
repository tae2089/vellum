import {
  ContentEditHistory,
  getMessages,
  type NormalizedRect,
  type PdfImageObjectInfo,
  type PdfTextObjectInfo,
  type VellumLocale,
} from "@vellum/core";
import { css, html, LitElement, nothing, type TemplateResult } from "lit";
import { renderReflowPreview } from "./content-edit-reflow.js";

export type SelectedContentTarget =
  { kind: "text"; objectIndex: number } | { kind: "image"; objectIndex: number } | null;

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
  selected: SelectedContentTarget = null;
  draftText = "";
  draftRect: NormalizedRect = { left: 0, top: 0, width: 0.2, height: 0.1 };
  canUndo = false;
  canRedo = false;

  selectText(obj: PdfTextObjectInfo): void {
    this.selected = { kind: "text", objectIndex: obj.objectIndex };
    this.draftText = obj.text;
  }

  selectImage(obj: PdfImageObjectInfo): void {
    this.selected = { kind: "image", objectIndex: obj.objectIndex };
    this.draftRect = { ...obj.rect };
  }

  applyTextEdit(): void {
    if (this.selected?.kind !== "text") return;
    const obj = this.textObjects.find((t) => t.objectIndex === this.selected?.objectIndex);
    if (!obj) return;
    const cmd = {
      kind: "replace-text" as const,
      pageIndex: obj.pageIndex,
      objectIndex: obj.objectIndex,
      before: obj.text,
      after: this.draftText,
    };
    this.history.push(cmd);
    this.syncHistoryState();
    this.textObjects = this.textObjects.map((t) =>
      t.objectIndex === obj.objectIndex ? { ...t, text: this.draftText } : t,
    );
    this.dispatchEvent(
      new CustomEvent("vellum-content-edit-text", { detail: cmd, bubbles: true, composed: true }),
    );
  }

  applyImageTransform(): void {
    if (this.selected?.kind !== "image") return;
    const obj = this.imageObjects.find((i) => i.objectIndex === this.selected?.objectIndex);
    if (!obj) return;
    const nextRect = { ...this.draftRect };
    const cmd = {
      kind: "transform-image" as const,
      pageIndex: obj.pageIndex,
      objectIndex: obj.objectIndex,
      before: { ...obj.rect },
      after: nextRect,
    };
    this.history.push(cmd);
    this.syncHistoryState();
    this.imageObjects = this.imageObjects.map((i) =>
      i.objectIndex === obj.objectIndex ? { ...i, rect: nextRect } : i,
    );
    this.dispatchEvent(
      new CustomEvent("vellum-content-edit-image", { detail: cmd, bubbles: true, composed: true }),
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
    const selectedList = this.selected?.kind === "text" ? this.textObjects : this.imageObjects;
    const selectedMatchesPage =
      this.selected !== null &&
      selectedList.some(
        (item) => item.objectIndex === this.selected?.objectIndex && item.pageIndex === pageIndex,
      );
    this.textObjects = this.textObjects.map((t) =>
      t.pageIndex === pageIndex ? { ...t, objectIndex: shift(t.objectIndex) } : t,
    );
    this.imageObjects = this.imageObjects.map((img) =>
      img.pageIndex === pageIndex ? { ...img, objectIndex: shift(img.objectIndex) } : img,
    );
    if (this.selected && selectedMatchesPage) {
      this.selected = { ...this.selected, objectIndex: shift(this.selected.objectIndex) };
    }
  }

  undo(): void {
    const cmd = this.history.undo();
    if (!cmd) return;
    this.syncHistoryState();
    if (cmd.kind === "replace-text") {
      this.textObjects = this.textObjects.map((t) =>
        t.objectIndex === cmd.objectIndex ? { ...t, text: cmd.before } : t,
      );
      this.draftText = cmd.before;
    } else {
      this.imageObjects = this.imageObjects.map((i) =>
        i.objectIndex === cmd.objectIndex ? { ...i, rect: { ...cmd.before } } : i,
      );
      this.draftRect = { ...cmd.before };
    }
    this.dispatchEvent(
      new CustomEvent("vellum-content-edit-undo", { detail: cmd, bubbles: true, composed: true }),
    );
  }

  redo(): void {
    const cmd = this.history.redo();
    if (!cmd) return;
    this.syncHistoryState();
    if (cmd.kind === "replace-text") {
      this.textObjects = this.textObjects.map((t) =>
        t.objectIndex === cmd.objectIndex ? { ...t, text: cmd.after } : t,
      );
      this.draftText = cmd.after;
    } else {
      this.imageObjects = this.imageObjects.map((i) =>
        i.objectIndex === cmd.objectIndex ? { ...i, rect: { ...cmd.after } } : i,
      );
      this.draftRect = { ...cmd.after };
    }
    this.dispatchEvent(
      new CustomEvent("vellum-content-edit-redo", { detail: cmd, bubbles: true, composed: true }),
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
    const ui = getMessages(this.locale).ui;
    return html`
      <div class="canvas-overlay" role="region" aria-label=${ui.contentEditOverlayLabel}>
        ${this.textObjects.map(
          (t) => html`
            <button
              type="button"
              class="obj-box text"
              data-text-obj=${t.objectIndex}
              data-selected=${this.selected?.kind === "text" && this.selected.objectIndex === t.objectIndex ? "true" : "false"}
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
              data-selected=${this.selected?.kind === "image" && this.selected.objectIndex === img.objectIndex ? "true" : "false"}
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
          this.selected?.kind === "text"
            ? html`
                <div class="row" data-editor="text">
                  <input
                    type="text"
                    aria-label=${ui.contentEditTextLabel}
                    .value=${this.draftText}
                    @input=${(e: Event) => {
                      this.draftText = (e.target as HTMLInputElement).value;
                    }}
                  />
                  <button type="button" class="primary" data-action="apply-text" @click=${this.applyTextEdit}>${ui.contentEditApplyText}</button>
                </div>
                ${renderReflowPreview(this.draftText, this.reflowMaxWidthPts, this.locale)}
              `
            : nothing
        }
        ${
          this.selected?.kind === "image"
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

import type { Annotation, VellumUiMessages } from "@vellum-sdk/core";
import { html, nothing } from "lit";
import { keyed } from "lit/directives/keyed.js";
import type { AnnotationEdits } from "../controllers/annotation-edits.js";
import {
  type AddWatermark,
  DEFAULT_WATERMARK,
  type WatermarkInput,
} from "../controllers/watermarks.js";
import { icon } from "./icons.js";

interface DialogOptions {
  /** Ends the class and id, because the add and edit dialogs can both be in the page. */
  name: "add" | "edit";
  heading: string;
  submitLabel: string | undefined;
  initial: { text: string; opacity: number };
  /** Number of pages to offer; omitted when an existing watermark is edited. */
  pageCount?: number;
  messages: VellumUiMessages;
  apply: (input: WatermarkInput) => Promise<boolean>;
}

const percent = (opacity: number) => Math.round(opacity * 100);

function openDialog(event: Event) {
  const dialog = (event.currentTarget as HTMLElement).nextElementSibling;
  if (dialog instanceof HTMLDialogElement) showDialog(dialog);
}

function showDialog(dialog: HTMLDialogElement) {
  if (dialog.open) return;
  dialog.querySelector("form")?.reset();
  updateOpacity(dialog);
  showError(dialog, "");
  dialog.showModal();
  dialog.querySelector<HTMLInputElement>('input[type="text"]')?.select();
}

function closeDialog(event: Event) {
  (event.currentTarget as HTMLElement).closest("dialog")?.close();
}

function updateOpacity(root: ParentNode) {
  const range = root.querySelector<HTMLInputElement>('input[type="range"]');
  const output = root.querySelector("output");
  if (range && output) output.value = `${range.value}%`;
}

function showError(root: ParentNode, text: string) {
  const error = root.querySelector<HTMLElement>("[data-error]");
  if (!error) return;
  // This dialog stays in the page while closed, so it has an alert only while there is an error.
  if (text) error.setAttribute("role", "alert");
  else error.removeAttribute("role");
  error.textContent = text;
  error.hidden = !text;
}

async function submitDialog(event: SubmitEvent, { initial, messages, apply }: DialogOptions) {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  const field = form.querySelector<HTMLInputElement>('input[type="text"]');
  const button = form.querySelector<HTMLButtonElement>('button[type="submit"]');
  if (!field || !button || button.disabled) return;
  const data = new FormData(form);
  const text = field.value.trim();
  if (!text) {
    showError(form, messages.annotationTextRequired);
    field.focus();
    return;
  }
  const value = Number(data.get("opacity"));
  // Keep an imported value such as 0.333 when the slider did not move.
  const opacity = value === percent(initial.opacity) ? initial.opacity : value / 100;
  button.disabled = true;
  try {
    if (await apply({ text, opacity, allPages: data.get("pages") === "all" }))
      form.closest("dialog")?.close();
    else showError(form, messages.annotationEditFailed);
  } catch {
    // The viewer's mutation handler also emits the SDK error to the host.
    showError(form, messages.annotationEditFailed);
  } finally {
    button.disabled = false;
  }
}

function renderDialog(options: DialogOptions) {
  const { name, heading, submitLabel, initial, pageCount, messages } = options;
  const headingId = `watermark-${name}-heading`;
  return html`<dialog class="annotation-dialog watermark-dialog" data-name=${name} aria-labelledby=${headingId}
    @keydown=${(event: KeyboardEvent) => event.stopPropagation()}>
    <form novalidate @submit=${(event: SubmitEvent) => submitDialog(event, options)}
      @input=${(event: Event) => {
        const form = event.currentTarget as HTMLFormElement;
        updateOpacity(form);
        showError(form, "");
      }}>
      <h2 id=${headingId}>${heading}</h2>
      <label>${messages.watermarkText}
        <input type="text" name="text" required autocomplete="off" .defaultValue=${initial.text} />
      </label>
      <label class="range-label">${messages.watermarkOpacity} <output .value=${`${percent(initial.opacity)}%`}></output>
        <input type="range" name="opacity" min=${Math.min(5, percent(initial.opacity))} max="100" aria-label=${messages.watermarkOpacity ?? nothing}
          .defaultValue=${String(percent(initial.opacity))} />
      </label>
      ${
        pageCount === undefined
          ? nothing
          : html`<fieldset>
              <legend>${messages.watermarkPages}</legend>
              <label><input type="radio" name="pages" value="current" checked />${messages.watermarkCurrentPage}</label>
              <label><input type="radio" name="pages" value="all" />${messages.watermarkAllPages} (${pageCount})</label>
            </fieldset>`
      }
      <div data-error hidden></div>
      <footer>
        <button type="button" @click=${closeDialog}>${messages.cancel}</button>
        <button type="submit">${submitLabel}</button>
      </footer>
    </form>
  </dialog>`;
}

/** The dialog is outside the menu that opens it, because a closed menu would hide it too. */
export function openAddWatermark(opener: HTMLElement) {
  const root = opener.getRootNode() as ShadowRoot;
  const dialog = root.querySelector<HTMLDialogElement>("dialog.watermark-dialog[data-name=add]");
  if (dialog) showDialog(dialog);
}

export function renderAddWatermark(
  add: AddWatermark,
  document: NonNullable<AnnotationEdits["document"]>,
  messages: VellumUiMessages,
) {
  // A replaced document closes a dialog that was opened for the previous one.
  return keyed(
    document,
    renderDialog({
      name: "add",
      heading: messages.watermark,
      submitLabel: messages.watermarkAdd,
      initial: DEFAULT_WATERMARK,
      pageCount: document.pages.length,
      messages,
      apply: add,
    }),
  );
}

export function renderEditWatermark(
  edits: AnnotationEdits,
  mark: Annotation,
  messages: VellumUiMessages,
) {
  const { kind } = mark;
  const canEdit = kind.type === "watermark" && edits.editable(mark);
  return html`
    <button type="button" class="icon-btn" data-action="edit-annotation" aria-haspopup="dialog" title=${messages.editAnnotation}
      aria-label=${messages.editAnnotation} ?disabled=${!canEdit} @click=${openDialog}>${icon("edit")}</button>${
        canEdit
          ? keyed(
              edits.document,
              keyed(
                mark.id,
                renderDialog({
                  name: "edit",
                  heading: messages.watermark,
                  submitLabel: messages.saveAnnotationEdit,
                  initial: kind,
                  messages,
                  apply: async ({ text, opacity }) =>
                    (text === kind.text && opacity === kind.opacity) ||
                    edits.setWatermark(mark, text, opacity),
                }),
              ),
            )
          : nothing
      }
  `;
}

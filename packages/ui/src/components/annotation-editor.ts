import type { Annotation, VellumUiMessages } from "@vellum-sdk/core";
import { html, nothing } from "lit";
import { keyed } from "lit/directives/keyed.js";
import { type AnnotationEdits, annotationText } from "../controllers/annotation-edits.js";
import { icon } from "./icons.js";
import { renderEditWatermark } from "./watermark-dialog.js";

export function openAnnotationEditor(root: ParentNode, id: string) {
  const dialog = root.querySelector<HTMLDialogElement>("dialog.annotation-editor");
  if (!dialog || dialog.open || dialog.dataset.for !== id) return;
  dialog.showModal();
  const field = dialog.querySelector("textarea");
  field?.removeAttribute("aria-invalid");
  field?.focus();
  field?.select();
}

function editor(mark: Annotation, edits: AnnotationEdits, messages: VellumUiMessages) {
  const label = mark.kind.type === "note" ? messages.note : messages.freeText;
  const original = annotationText(mark);
  const cancel = (event: Event) => (event.currentTarget as HTMLElement).closest("dialog")?.close();
  async function submit(event: SubmitEvent) {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const field = form.querySelector("textarea");
    const error = form.querySelector<HTMLElement>('[role="alert"]');
    const button = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (!field || !error || !button || button.disabled) return;
    if (!field.value.trim()) {
      error.textContent = messages.annotationTextRequired;
      error.hidden = false;
      field.setAttribute("aria-invalid", "true");
      field.focus();
      return;
    }
    error.textContent = messages.annotationEditFailed;
    if (field.value === original) return cancel(event);
    button.disabled = true;
    field.readOnly = true;
    try {
      const applied = await edits.setText(mark, field.value);
      if (applied) form.closest("dialog")?.close();
      else error.hidden = false;
    } catch {
      // The viewer's mutation handler also emits the SDK error to the host.
      error.hidden = false;
    } finally {
      button.disabled = false;
      field.readOnly = false;
    }
  }
  return html`<dialog class="annotation-dialog annotation-editor" aria-labelledby="edit-annotation-heading" data-for=${mark.id}
  @keydown=${(event: KeyboardEvent) => event.stopPropagation()}
  @close=${(event: Event) => {
    const dialog = event.currentTarget as HTMLDialogElement;
    dialog.querySelector("form")?.reset();
    const alert = dialog.querySelector<HTMLElement>('[role="alert"]');
    if (alert) alert.hidden = true;
  }}>
   <form @submit=${submit}>
    <h2 id="edit-annotation-heading">${messages.editAnnotation}</h2>
    <label>${label}<textarea required rows="5" aria-describedby="annotation-edit-error" @input=${(
      event: Event,
    ) => {
      const field = event.currentTarget as HTMLTextAreaElement;
      field.removeAttribute("aria-invalid");
      const error = field.form?.querySelector<HTMLElement>('[role="alert"]');
      if (error) error.hidden = true;
    }} .defaultValue=${original}></textarea></label>
    <div id="annotation-edit-error" role="alert" hidden></div>
    <footer>
     <button type="button" data-action="cancel-annotation-edit" @click=${cancel}>${messages.cancel}</button>
     <button type="submit" data-action="apply-annotation-edit">${messages.saveAnnotationEdit}</button>
    </footer>
   </form>
 </dialog>`;
}

export function renderEditButton(edits: AnnotationEdits | undefined, messages: VellumUiMessages) {
  const mark = edits?.selected();
  if (edits && mark?.kind.type === "watermark") return renderEditWatermark(edits, mark, messages);
  const canEdit = !!mark && edits?.editable(mark) && annotationText(mark) !== undefined;
  return html`
    <button type="button" class="icon-btn" data-action="edit-annotation" aria-haspopup="dialog" title=${messages.editAnnotation}
      aria-label=${messages.editAnnotation} ?disabled=${!canEdit}
      @click=${(event: MouseEvent) => {
        if (canEdit && mark)
          openAnnotationEditor(
            (event.currentTarget as Element).getRootNode() as ShadowRoot,
            mark.id,
          );
      }}>${icon("edit")}</button>
    ${canEdit && mark && edits ? keyed(edits.document, keyed(mark.id, keyed(annotationText(mark), editor(mark, edits, messages)))) : nothing}
  `;
}

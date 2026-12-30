import type { NormalizedRect, VellumUiMessages } from "@vellum-sdk/core";
import { html, nothing } from "lit";
import { ref } from "lit/directives/ref.js";

type Field = keyof NormalizedRect;
const fields = ["left", "top", "width", "height"] as const;

function validField(field: Field, value: number): boolean {
  return Number.isFinite(value) && (field === "left" || field === "top" || value > 0);
}

export function validImageRect(rect: NormalizedRect): boolean {
  return fields.every((field) => validField(field, rect[field]));
}

export function renderImageEditor(
  rect: NormalizedRect,
  ui: VellumUiMessages,
  change: (field: Field, value: number) => void,
  apply: () => void,
) {
  const labels = {
    left: ui.contentEditImageLeft,
    top: ui.contentEditImageTop,
    width: ui.contentEditImageWidth,
    height: ui.contentEditImageHeight,
  };
  const valid = validImageRect(rect);
  return html`
    <div class="coords" data-editor="image">
      ${fields.map((field) => {
        const value = rect[field];
        const invalid = !validField(field, value);
        // Keep an empty field distinct from a valid zero origin. Each handler
        // merges into the current draft, including input events in the same tick.
        const update = (event: Event) =>
          change(field, (event.currentTarget as HTMLInputElement).valueAsNumber);
        return html`
          <label>
            ${labels[field]}
            <input
              type="number"
              step="0.01"
              required
              aria-invalid=${invalid ? "true" : "false"}
              aria-describedby=${invalid ? "image-rect-error" : nothing}
              ${ref((element) => {
                // Reassigning .value while the browser is composing "-",
                // ".25" or "0.0" can silently drop the sign or decimal point.
                if (
                  element instanceof HTMLInputElement &&
                  !Object.is(element.valueAsNumber, value)
                ) {
                  element.value = Number.isFinite(value) ? String(value) : "";
                }
              })}
              @input=${update}
              @change=${update}
            />
          </label>
        `;
      })}
    </div>
    ${valid ? nothing : html`<div id="image-rect-error" role="alert">${ui.contentEditImageInvalid}</div>`}
    <button type="button" class="primary" data-action="apply-image" ?disabled=${!valid} @click=${apply}>
      ${ui.contentEditApplyImage}
    </button>
  `;
}

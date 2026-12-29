import type {
  PdfEncryptionOptions,
  RedactionRemovedSecurityInfo,
  VellumUiMessages,
} from "@vellum/core";
import { html, render } from "lit";
import type { VellumEncryptionDialogElement } from "./encryption-dialog.js";

export type RedactionSecurityChoice = "set-password" | "remove-security" | "cancel";

export interface RedactionSecurityDialogOptions {
  messages: VellumUiMessages;
  trigger: HTMLElement;
  signal: AbortSignal;
}

const pending = new WeakSet<ShadowRoot>();

function handleKey(
  event: KeyboardEvent,
  root: ShadowRoot,
  buttons: HTMLButtonElement[],
  dismiss: () => void,
): void {
  event.stopPropagation();
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === "Escape") {
    event.preventDefault();
    dismiss();
    return;
  }
  if (event.key !== "Tab" || buttons.length === 0) return;
  event.preventDefault();
  const idx = buttons.indexOf(root.activeElement as HTMLButtonElement);
  const start = idx < 0 ? (event.shiftKey ? 0 : -1) : idx;
  buttons[(start + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length].focus();
}

/**
 * Prompts the user before saving/flattening/extracting a PDF whose existing security was
 * removed during redaction (#3977). Offers `[Set new password]`, `[Save without security]`,
 * and `[Cancel]`.
 */
export function requestRedactionSecurityChoice(
  root: ShadowRoot,
  options: RedactionSecurityDialogOptions,
): Promise<RedactionSecurityChoice> {
  const { messages: ui, trigger, signal } = options;
  const doc = root.ownerDocument;
  const view = doc.defaultView;
  if (!view || !root.isConnected || signal.aborted || pending.has(root)) {
    return Promise.resolve("cancel");
  }

  const dialog = doc.createElement("dialog");
  dialog.dataset.action = "redaction-security-dialog";
  dialog.className = "action-confirmation redaction-security-dialog";
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", "redact-security-title");
  dialog.setAttribute("aria-describedby", "redact-security-msg");
  const escapeId = "redact-security-escape";
  pending.add(root);

  return new Promise((resolve) => {
    let settled = false;
    const buttons = () => [...dialog.querySelectorAll<HTMLButtonElement>("button")];
    const finish = (choice: RedactionSecurityChoice) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      dialog.removeEventListener("keydown", onKeyDown);
      dialog.removeEventListener("cancel", onCancel);
      render(null, dialog);
      if (dialog.open) dialog.close();
      dialog.remove();
      pending.delete(root);
      if (trigger.isConnected && !signal.aborted) trigger.focus();
      resolve(choice);
    };
    const onAbort = () => finish("cancel");
    const onCancel = (e: Event) => {
      e.preventDefault();
      finish("cancel");
    };
    const onKeyDown = (e: KeyboardEvent) => handleKey(e, root, buttons(), () => finish("cancel"));

    render(
      html`
        <h3 id="redact-security-title">
          ${ui.redactionSecurityRemovedTitle ?? "Existing security settings were removed"}
        </h3>
        <p id="redact-security-msg">
          ${
            ui.redactionSecurityRemovedMessage ??
            "Applying redactions removed the document's existing security settings. Set a new password if you need password protection or print and edit restrictions."
          }
        </p>
        <p class="a11y-hint" id=${escapeId}>${ui.a11yDialogEscapeHint}</p>
        <div class="action-confirmation-buttons">
          <button
            type="button"
            class="primary"
            data-action="set-new-password"
            @click=${() => finish("set-password")}
          >
            ${ui.redactionSecuritySetNewPassword ?? "Set new password"}
          </button>
          <button
            type="button"
            data-action="save-without-security"
            @click=${() => finish("remove-security")}
          >
            ${ui.redactionSecuritySaveUnprotected ?? "Save without security"}
          </button>
          <button type="button" data-action="cancel" @click=${() => finish("cancel")}>
            ${ui.cancel}
          </button>
        </div>
      `,
      dialog,
    );

    dialog.addEventListener("keydown", onKeyDown);
    dialog.addEventListener("cancel", onCancel);
    signal.addEventListener("abort", onAbort, { once: true });
    root.appendChild(dialog);
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    dialog.querySelector<HTMLButtonElement>('[data-action="set-new-password"]')?.focus();
  });
}

/**
 * Opens `<vellum-encryption-dialog>` sequentially after the security-removed notice closes,
 * pre-populated with the document's original algorithm and `/P` permission flags (#3977).
 */
export function requestModalEncryptionOptions(
  root: ShadowRoot,
  info: RedactionRemovedSecurityInfo,
  options: RedactionSecurityDialogOptions,
): Promise<PdfEncryptionOptions | null> {
  const { messages: ui, trigger, signal } = options;
  const doc = root.ownerDocument;
  if (!root.isConnected || signal.aborted || pending.has(root)) {
    return Promise.resolve(null);
  }

  const wrapper = doc.createElement("dialog");
  wrapper.dataset.action = "redaction-new-encryption-dialog";
  wrapper.className = "action-confirmation redaction-new-encryption-dialog";
  const enc = doc.createElement("vellum-encryption-dialog") as VellumEncryptionDialogElement;
  enc.messages = ui;
  enc.open = true;
  enc.returnFocus = trigger;
  enc.applyInitialEncryption(info);
  pending.add(root);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: PdfEncryptionOptions | null) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      wrapper.removeEventListener("cancel", onCancel);
      enc.removeEventListener("vellum-encrypt-save", onSave);
      enc.removeEventListener("vellum-encrypt-cancel", onDismiss);
      enc.clearPasswords();
      if (wrapper.open) wrapper.close();
      wrapper.remove();
      pending.delete(root);
      if (trigger.isConnected && !signal.aborted) trigger.focus();
      resolve(result);
    };
    const onAbort = () => finish(null);
    const onCancel = (e: Event) => {
      e.preventDefault();
      finish(null);
    };
    const onDismiss = () => finish(null);
    const onSave = (e: Event) => {
      const detail = (e as CustomEvent<PdfEncryptionOptions>).detail;
      finish(detail ?? null);
    };
    wrapper.addEventListener("cancel", onCancel);
    enc.addEventListener("vellum-encrypt-save", onSave);
    enc.addEventListener("vellum-encrypt-cancel", onDismiss);
    signal.addEventListener("abort", onAbort, { once: true });
    wrapper.appendChild(enc);
    root.appendChild(wrapper);
    if (typeof wrapper.showModal === "function") wrapper.showModal();
    else wrapper.setAttribute("open", "");
  });
}

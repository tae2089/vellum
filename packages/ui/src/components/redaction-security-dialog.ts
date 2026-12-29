import {
  type PdfEncryptionOptions,
  type RedactionRemovedSecurityInfo,
  type TrustedTypesPolicyLike,
  VellumError,
  type VellumUiMessages,
} from "@vellum/core";
import { html, render } from "lit";
import type { VellumEncryptionDialogElement } from "./encryption-dialog.js";
import { loadEncryptionDialogModule } from "./viewer-module.js";

export type RedactionSecurityChoice = "set-password" | "remove-security" | "cancel";

export interface RedactionSecurityDialogOptions {
  messages: VellumUiMessages;
  trigger: HTMLElement;
  signal: AbortSignal;
  trustedTypesPolicy?: TrustedTypesPolicyLike;
  loadEncryptionDialog?: (policy?: TrustedTypesPolicyLike) => Promise<void>;
  title?: string;
  message?: string;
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
  const { messages: ui, trigger, signal, title, message } = options;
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
          ${title ?? ui.redactionSecurityRemovedTitle ?? "Existing security settings were removed"}
        </h3>
        <p id="redact-security-msg">
          ${
            message ??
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

/** Shows a visible alert dialog when the encryption settings module fails to load (#4003). */
export function showRedactionSecurityError(
  root: ShadowRoot,
  options: RedactionSecurityDialogOptions,
): Promise<void> {
  const { messages: ui, trigger, signal, title, message } = options;
  const doc = root.ownerDocument;
  if (!root.isConnected || signal.aborted || pending.has(root)) {
    return Promise.resolve();
  }
  const dialog = doc.createElement("dialog");
  dialog.dataset.action = "redaction-security-error-dialog";
  dialog.className = "action-confirmation redaction-security-error-dialog";
  dialog.setAttribute("role", "alertdialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", "redact-security-err-title");
  dialog.setAttribute("aria-describedby", "redact-security-err-msg");
  pending.add(root);

  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      dialog.removeEventListener("cancel", onCancel);
      render(null, dialog);
      if (dialog.open) dialog.close();
      dialog.remove();
      pending.delete(root);
      if (trigger.isConnected && !signal.aborted) trigger.focus();
      resolve();
    };
    const onAbort = () => finish();
    const onCancel = (e: Event) => {
      e.preventDefault();
      finish();
    };
    render(
      html`
        <h3 id="redact-security-err-title">
          ${title ?? ui.redactionSecurityDialogLoadErrorTitle ?? "Could not open password settings"}
        </h3>
        <p id="redact-security-err-msg">
          ${
            message ??
            ui.redactionSecurityDialogLoadError ??
            "Could not load the password settings dialog. Please try again or choose Save without security."
          }
        </p>
        <div class="action-confirmation-buttons">
          <button type="button" class="primary" data-action="close-error" @click=${finish}>
            ${ui.close}
          </button>
        </div>
      `,
      dialog,
    );
    dialog.addEventListener("cancel", onCancel);
    signal.addEventListener("abort", onAbort, { once: true });
    root.appendChild(dialog);
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    dialog.querySelector<HTMLButtonElement>('[data-action="close-error"]')?.focus();
  });
}

/**
 * Lazy-loads `<vellum-encryption-dialog>` through the CSP/Trusted-Types loader, then opens
 * it pre-populated with the document's original algorithm and `/P` permission flags (#3977, #4003).
 */
export async function requestModalEncryptionOptions(
  root: ShadowRoot,
  info: RedactionRemovedSecurityInfo,
  options: RedactionSecurityDialogOptions,
): Promise<PdfEncryptionOptions | null> {
  const { messages: ui, trigger, signal, trustedTypesPolicy, loadEncryptionDialog } = options;
  const doc = root.ownerDocument;
  if (!root.isConnected || signal.aborted || pending.has(root)) {
    return null;
  }

  pending.add(root);
  try {
    const loader = loadEncryptionDialog ?? loadEncryptionDialogModule;
    await loader(trustedTypesPolicy);
  } catch (cause) {
    pending.delete(root);
    throw new VellumError(
      "WASM_LOAD_FAILED",
      ui.redactionSecurityDialogLoadError ?? "Could not load the password settings dialog.",
      { cause },
    );
  }

  if (!root.isConnected || signal.aborted) {
    pending.delete(root);
    return null;
  }

  const wrapper = doc.createElement("dialog");
  wrapper.dataset.action = "redaction-new-encryption-dialog";
  wrapper.className = "action-confirmation redaction-new-encryption-dialog";
  const enc = doc.createElement("vellum-encryption-dialog") as VellumEncryptionDialogElement;
  doc.defaultView?.customElements?.upgrade?.(enc);
  if (typeof enc.applyInitialEncryption !== "function") {
    pending.delete(root);
    throw new VellumError(
      "WASM_LOAD_FAILED",
      ui.redactionSecurityDialogLoadError ?? "Could not load the password settings dialog.",
    );
  }
  enc.messages = ui;
  enc.open = true;
  enc.returnFocus = trigger;
  enc.applyInitialEncryption(info);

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

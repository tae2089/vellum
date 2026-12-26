import { html, render } from "lit";

interface ActionConfirmationOptions {
  title: string;
  message: string;
  action: string;
  cancel: string;
  escapeHint: string;
  trigger: HTMLElement;
  signal: AbortSignal;
}

const pending = new WeakSet<ShadowRoot>();

function handleDialogKey(
  event: KeyboardEvent,
  root: ShadowRoot,
  cancel: HTMLButtonElement,
  confirm: HTMLButtonElement,
  dismiss: () => void,
): void {
  event.stopPropagation();
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === "Escape") {
    event.preventDefault();
    dismiss();
    return;
  }
  if (event.key !== "Tab") return;
  event.preventDefault();
  // With exactly two buttons, either Tab direction moves to the other one.
  const active = root.activeElement;
  if (active === cancel) confirm.focus();
  else if (active === confirm) cancel.focus();
  else (event.shiftKey ? confirm : cancel).focus();
}

/** A second request must never share the first request's approval. */
export function requestActionConfirmation(
  root: ShadowRoot,
  options: ActionConfirmationOptions,
): Promise<boolean> {
  const { signal, trigger } = options;
  const doc = root.ownerDocument;
  const view = doc.defaultView;
  if (!view || !root.isConnected || signal.aborted || pending.has(root)) {
    return Promise.resolve(false);
  }

  const dialog = doc.createElement("dialog");
  dialog.dataset.action = "confirm-dialog";
  dialog.className = "action-confirmation";
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", "confirm-title");
  dialog.setAttribute("aria-describedby", "confirm-message confirm-escape");
  render(
    html`
      <h2 id="confirm-title">
        <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false">
          <path d="M10.3 4a2 2 0 0 1 3.4 0l8 14a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3z" />
          <path d="M12 9v4m0 4v.01" />
        </svg>
        ${options.title}
      </h2>
      <p id="confirm-message">${options.message}</p>
      <p id="confirm-escape">${options.escapeHint}</p>
      <div class="confirm-actions">
        <button type="button" data-action="cancel">${options.cancel}</button>
        <button type="button" data-action="confirm">${options.action}</button>
      </div>
    `,
    dialog,
    { creationScope: doc },
  );
  const [cancel, confirm] = dialog.querySelectorAll("button");
  const lifetime = new view.AbortController();
  const listeners = { signal: lifetime.signal };
  pending.add(root);

  return new Promise<boolean>((resolve) => {
    function finish(approved: boolean) {
      if (lifetime.signal.aborted) return;
      lifetime.abort();
      // Native close() restores the previous focus. On document replacement that
      // element can be a control reused by the next document.
      if (!signal.aborted && dialog.open) dialog.close();
      dialog.remove();
      if (!approved && !signal.aborted && trigger.isConnected && !trigger.matches(":disabled")) {
        trigger.focus({ preventScroll: true });
      }
      pending.delete(root);
      resolve(approved && !signal.aborted);
    }
    const dismiss = () => finish(false);
    signal.addEventListener("abort", dismiss, listeners);
    cancel.addEventListener("click", dismiss, listeners);
    confirm.addEventListener("click", () => finish(true), listeners);
    dialog.addEventListener("cancel", dismiss, listeners);
    dialog.addEventListener("close", dismiss, listeners);
    dialog.addEventListener(
      "keydown",
      (event) => handleDialogKey(event, root, cancel, confirm, dismiss),
      listeners,
    );

    root.append(dialog);
    try {
      dialog.showModal();
      if (dialog.open && !signal.aborted) cancel.focus();
    } catch {
      dismiss();
    }
  });
}

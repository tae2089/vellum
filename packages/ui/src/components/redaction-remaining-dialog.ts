import type {
  RedactionRemainingKind,
  RedactionRemainingLocation,
  VellumUiMessages,
} from "@vellum-sdk/core";
import { html, nothing, render } from "lit";

export type RemainingRedactionReviewChoice =
  | { type: "cancel" }
  | { type: "continue" }
  | { type: "goto"; location: RedactionRemainingLocation; selectRedact: boolean };

export interface RemainingRedactionDialogOptions {
  locations: readonly RedactionRemainingLocation[];
  messages: VellumUiMessages;
  trigger: HTMLElement;
  signal: AbortSignal;
}

const pending = new WeakSet<ShadowRoot>();

function kindLabel(kind: RedactionRemainingKind, ui: VellumUiMessages): string {
  switch (kind) {
    case "note":
      return ui.remainingRedactionKindNote ?? "Note";
    case "field":
      return ui.remainingRedactionKindField ?? "Form field";
    case "bookmark":
      return ui.remainingRedactionKindBookmark ?? "Bookmark";
    case "link":
      return ui.remainingRedactionKindLink ?? "Link";
    case "attachment":
      return ui.remainingRedactionKindAttachment ?? "Attachment";
    case "pattern":
      return ui.remainingRedactionKindPattern ?? "Pattern";
  }
}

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

/** Formats a single remaining location row in the viewer locale with zero PII (#3966). */
export function formatRemainingLocationItem(
  loc: RedactionRemainingLocation,
  ui: VellumUiMessages,
): string {
  const label = kindLabel(loc.kind, ui);
  if (loc.pageIndex === undefined) return label;
  const page = (ui.remainingRedactionOnPage ?? "Page {page}").replace(
    "{page}",
    String(loc.pageIndex + 1),
  );
  return `${label} (${page})`;
}

/**
 * Privacy-safe pre-save review dialog listing unredacted PDF locations where redacted
 * information may still exist (#3966). Never renders any redacted text.
 */
export function requestRemainingRedactionReview(
  root: ShadowRoot,
  options: RemainingRedactionDialogOptions,
): Promise<RemainingRedactionReviewChoice> {
  const { signal, trigger, messages: ui, locations } = options;
  const doc = root.ownerDocument;
  const view = doc.defaultView;
  if (!view || !root.isConnected || signal.aborted || pending.has(root) || locations.length === 0) {
    return Promise.resolve({ type: "cancel" });
  }

  const dialog = doc.createElement("dialog");
  dialog.dataset.action = "remaining-redaction-dialog";
  dialog.className = "action-confirmation remaining-redaction-dialog";
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", "remaining-redact-title");
  dialog.setAttribute("aria-describedby", "remaining-redact-desc");

  render(
    html`
      <h2 id="remaining-redact-title">
        ${ui.remainingRedactionsTitle ?? "Redacted information may remain"}
      </h2>
      <p id="remaining-redact-desc">
        ${
          ui.remainingRedactionsDescription ??
          "The following unredacted items may still contain redacted information. Redacted text is never shown for privacy."
        }
      </p>
      <ul class="remaining-redaction-list" data-testid="remaining-redaction-list">
        ${locations.map(
          (loc, i) => html`
            <li data-kind=${loc.kind} data-page-index=${loc.pageIndex ?? ""}>
              <span>${formatRemainingLocationItem(loc, ui)}</span>
              ${
                loc.pageIndex !== undefined
                  ? html`
                      <button type="button" data-action="goto" data-index=${String(i)}>
                        ${ui.remainingRedactionGoTo ?? "Go to location"}
                      </button>
                      <button type="button" data-action="goto-redact" data-index=${String(i)}>
                        ${ui.remainingRedactionGoAndRedact ?? "Go & select Redact"}
                      </button>
                    `
                  : nothing
              }
            </li>
          `,
        )}
      </ul>
      <div class="confirm-actions">
        <button type="button" data-action="cancel">
          ${ui.remainingRedactionCancel ?? ui.cancel}
        </button>
        <button type="button" data-action="continue">
          ${ui.remainingRedactionContinue ?? "Continue anyway"}
        </button>
      </div>
    `,
    dialog,
    { creationScope: doc },
  );

  const buttons = Array.from(dialog.querySelectorAll("button"));
  const cancelBtn = dialog.querySelector<HTMLButtonElement>('button[data-action="cancel"]');
  const lifetime = new view.AbortController();
  const listeners = { signal: lifetime.signal };
  pending.add(root);

  return new Promise<RemainingRedactionReviewChoice>((resolve) => {
    function finish(choice: RemainingRedactionReviewChoice) {
      if (lifetime.signal.aborted) return;
      lifetime.abort();
      if (!signal.aborted && dialog.open) dialog.close();
      dialog.remove();
      if (
        choice.type === "cancel" &&
        !signal.aborted &&
        trigger.isConnected &&
        !trigger.matches(":disabled")
      ) {
        trigger.focus({ preventScroll: true });
      }
      pending.delete(root);
      resolve(signal.aborted ? { type: "cancel" } : choice);
    }
    const dismiss = () => finish({ type: "cancel" });
    signal.addEventListener("abort", dismiss, listeners);
    dialog.addEventListener("cancel", dismiss, listeners);
    dialog.addEventListener("close", dismiss, listeners);
    dialog.addEventListener("keydown", (ev) => handleKey(ev, root, buttons, dismiss), listeners);
    for (const btn of buttons) {
      btn.addEventListener(
        "click",
        () => {
          const action = btn.dataset.action;
          if (action === "continue") return finish({ type: "continue" });
          if (action === "goto" || action === "goto-redact") {
            const loc = locations[Number(btn.dataset.index)];
            if (loc)
              return finish({
                type: "goto",
                location: loc,
                selectRedact: action === "goto-redact",
              });
          }
          dismiss();
        },
        listeners,
      );
    }
    root.append(dialog);
    try {
      dialog.showModal();
      if (dialog.open && !signal.aborted) (cancelBtn ?? buttons[0])?.focus();
    } catch {
      dismiss();
    }
  });
}

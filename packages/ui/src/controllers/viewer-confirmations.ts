import type { ReactiveController } from "lit";
import { requestActionConfirmation } from "../components/action-confirmation.js";
import type { ViewerShellProps } from "../components/viewer-shell.js";
import type { VellumViewerElement } from "../vellum-viewer.js";
import { BulkRedactionConfirmation, PageDeleteConfirmation } from "./confirmation-guards.js";
import { hasFileEdits, takeSelectedFile } from "./document-io.js";
import { type ExportActions, ViewerExports } from "./viewer-exports.js";
import { viewerPermissions } from "./viewer-permissions.js";

type Prompt = Pick<Parameters<typeof requestActionConfirmation>[1], "title" | "message" | "action">;

/** How to save from the question. Without the default bars there is no Save button to press. */
function saveChoice(host: VellumViewerElement, button: HTMLButtonElement | null) {
  if (button) return () => button.click();
  if (!host.hideBars || !host.getControlState().available.commands.includes("save")) return;
  return () => void host.runCommand({ type: "save" });
}

/** One modal per viewer. A document or search replacement invalidates the original decision. */
export class ViewerConfirmations implements ReactiveController {
  private pending?: { controller: AbortController; valid: () => boolean };

  private readonly exports: ViewerExports;

  constructor(private readonly host: VellumViewerElement) {
    this.exports = new ViewerExports(host);
    host.addController(this);
  }

  hostDisconnected(): void {
    this.pending?.controller.abort();
  }

  hostUpdate(): void {
    if (this.pending && !this.pending.valid()) this.pending.controller.abort();
  }

  actions(
    props: ViewerShellProps,
  ): ExportActions &
    Pick<
      ViewerShellProps,
      "onDeletePage" | "onRedactMatches" | "onFileInputChange" | "onDropFile"
    > {
    const ui = props.messages;
    const exports = this.exports.actions(props);
    const replace = async (file: File) => {
      const host = this.host;
      const root = host.shadowRoot;
      const engine = host.getEngine();
      if (!hasFileEdits(engine)) return props.onDropFile(file);
      if (!root || this.pending) return;
      const trigger = root.querySelector<HTMLButtonElement>('[data-action="save-pdf"]:enabled');
      const save = saveChoice(host, trigger);
      const controller = new AbortController();
      const epoch = host.getLoadEpoch();
      const revision = engine.getEditRevision();
      const valid = () =>
        host.isConnected &&
        host.getLoadEpoch() === epoch &&
        host.getEngine() === engine &&
        !engine.getState().loading;
      this.pending = { controller, valid };
      try {
        const answer = await requestActionConfirmation(root, {
          title: ui.openFile,
          message: ui.unsavedFile,
          cancel: ui.cancel,
          action: ui.discardFile,
          apply: save ? ui.savePdf : undefined,
          escapeHint: ui.a11yDialogEscapeHint,
          signal: controller.signal,
          trigger: trigger ?? host,
        });
        if (!valid() || !answer) return;
        if (answer === "apply") return save?.();
        if (revision === engine.getEditRevision() && !engine.getPendingEdits())
          props.onDropFile(file);
      } finally {
        this.pending = undefined;
      }
    };
    return {
      ...exports,
      onFileInputChange: (event) => {
        const file = takeSelectedFile(event);
        if (file) void replace(file);
      },
      onDropFile: (file) => void replace(file),
      onDeletePage: (index, trigger) => {
        const count = props.viewerState.document?.pageCount ?? 0;
        if (count <= 1 || index < 0 || index >= count) return;
        const guard = new PageDeleteConfirmation();
        const target = guard.request(String(this.host.getLoadEpoch()), count, index);
        void this.ask(
          props,
          trigger,
          {
            title: ui.deletePageConfirmTitle,
            message: ui.deletePageConfirmMessage.replace(
              "{page}",
              String(target.targetPageIndex + 1),
            ),
            action: ui.deletePage,
          },
          () =>
            guard.confirm(
              String(this.host.getLoadEpoch()),
              this.host.viewerState.document?.pageCount ?? 0,
              (page) => props.onDeletePage(page, trigger),
            ),
        );
      },
      onRedactMatches: (trigger) => {
        const { search } = props;
        const { matches } = search;
        if (!search.hasSearched || search.errorCode || props.redacting) return;
        const signature = () => JSON.stringify([search.query, search.wholeWord, search.regex]);
        const guard = new BulkRedactionConfirmation();
        const summary = guard.request(String(this.host.getLoadEpoch()), signature(), matches);
        if (!summary) return;
        void this.ask(
          props,
          trigger,
          {
            title: ui.bulkRedactionConfirmTitle,
            message: ui.bulkRedactionConfirmMessage
              .replace("{pages}", String(summary.pageCount))
              .replace("{count}", String(summary.matchCount)),
            action: ui.redactAllMatches,
          },
          () =>
            guard.confirm(String(this.host.getLoadEpoch()), signature(), search.matches, () =>
              props.onRedactMatches(trigger),
            ),
          () =>
            this.host.getEngine().supportsRedaction() &&
            !props.annotations.permissions.readOnly &&
            search.matches === matches &&
            search.hasSearched &&
            !search.errorCode,
        );
      },
    };
  }

  private async ask(
    props: ViewerShellProps,
    trigger: HTMLButtonElement,
    prompt: Prompt,
    apply: () => void,
    isCurrent: () => boolean = () => true,
  ): Promise<void> {
    const { host } = this;
    const root = host.shadowRoot;
    const doc = props.viewerState?.document;
    if (!root || !doc || this.pending) return;
    const engine = host.getEngine();
    const epoch = host.getLoadEpoch();
    const revision = engine.getEditRevision();
    const controller = new AbortController();
    const valid = () =>
      host.isConnected &&
      !host.inert &&
      !host.readOnly &&
      viewerPermissions(host).canModify &&
      !trigger.disabled &&
      root.contains(trigger) &&
      host.getLoadEpoch() === epoch &&
      host.getEngine() === engine &&
      engine.getState().document === doc &&
      !engine.getState().loading &&
      !engine.getPendingEdits() &&
      engine.getEditRevision() === revision &&
      isCurrent();
    if (!valid()) return;
    this.pending = { controller, valid };
    try {
      const confirmed = await requestActionConfirmation(root, {
        ...prompt,
        trigger,
        signal: controller.signal,
        cancel: props.messages.cancel,
        escapeHint: props.messages.a11yDialogEscapeHint,
      });
      // Do not yield between validating the snapshot and starting the edit.
      if (confirmed && !controller.signal.aborted && valid()) apply();
    } finally {
      this.pending = undefined;
    }
  }
}

import {
  type Annotation,
  countPendingRedactions,
  notifyPendingRedactions,
  type PendingRedactionExportKind,
  VellumError,
} from "@vellum/core";
import type { ReactiveController } from "lit";
import { requestActionConfirmation } from "../components/action-confirmation.js";
import type { ViewerShellProps } from "../components/viewer-shell.js";
import type { VellumViewerElement } from "../vellum-viewer.js";
import { canApplyRedactions, redactionSnapshot } from "./annotation-access.js";
import { dispatchOperationError } from "./load-failure.js";
import { viewerPermissions } from "./viewer-permissions.js";

export type ExportActions = Pick<
  ViewerShellProps,
  "onSavePdf" | "onEncryptSave" | "onFlattenPdf" | "onExtractPage" | "onPrint" | "onExportXfdf"
>;

function canExport(host: VellumViewerElement, action: PendingRedactionExportKind) {
  const policy = viewerPermissions(host);
  switch (action) {
    case "print":
      return policy.canPrint;
    case "extract":
    case "xfdf":
      return policy.canCopy;
    case "flatten":
      return !host.readOnly && policy.canModify;
    case "save":
      return true;
  }
}

/** Only interactive exports prompt. Programmatic and internal workspace saves stay headless. */
export class ViewerExports implements ReactiveController {
  private pending?: { controller: AbortController; current: () => boolean };

  constructor(private readonly host: VellumViewerElement) {
    host.addController(this);
  }

  hostDisconnected() {
    this.pending?.controller.abort();
  }

  hostUpdate() {
    if (this.pending && !this.pending.current()) this.pending.controller.abort();
  }

  actions(props: ViewerShellProps): ExportActions {
    const run = (
      action: PendingRedactionExportKind,
      trigger: HTMLButtonElement,
      send: (include: boolean, generic: boolean) => void,
    ) => {
      const generic =
        action === "print" ? this.host.genericPrintTitle : this.host.genericDownloadNames;
      void this.check(props, action, trigger, (include) => send(include, generic)).catch((error) =>
        dispatchOperationError(this.host, error),
      );
    };
    return {
      onSavePdf: (b) => run("save", b, (include, generic) => props.onSavePdf(b, include, generic)),
      onEncryptSave: (opts, b) => {
        // Report invalid input synchronously, before offering irreversible changes.
        if (!opts.userPassword && !opts.ownerPassword) return props.onEncryptSave?.(opts, b);
        run("save", b, (include, generic) => props.onEncryptSave?.(opts, b, include, generic));
      },
      onFlattenPdf: (b) => run("flatten", b, (_, generic) => props.onFlattenPdf(b, generic)),
      onPrint: (b) =>
        run("print", b, (_, generic) => props.onPrint(b, generic || this.host.genericPrintTitle)),
      onExtractPage: (page, b) =>
        run("extract", b, (_, generic) => props.onExtractPage(page, b, generic)),
      onExportXfdf: (b) => run("xfdf", b, () => props.onExportXfdf(b)),
    };
  }

  private async check(
    props: ViewerShellProps,
    action: PendingRedactionExportKind,
    trigger: HTMLButtonElement,
    send: (include: boolean) => void,
  ) {
    const { host } = this;
    const root = host.shadowRoot;
    const doc = props.viewerState.document;
    if (!root || !doc || this.pending || trigger.disabled || !canExport(host, action)) return;
    if (doc.mimeType !== "application/pdf") return send(false);
    const engine = host.getEngine();
    const epoch = host.getLoadEpoch();
    const controller = new AbortController();
    const current = () =>
      !controller.signal.aborted &&
      host.isConnected &&
      !host.inert &&
      trigger.isConnected &&
      !trigger.disabled &&
      host.getLoadEpoch() === epoch &&
      host.getEngine() === engine &&
      engine.getState().document === doc &&
      !engine.getState().loading &&
      canExport(host, action);
    if (!current()) return;
    this.pending = { controller, current };
    try {
      const edit = engine.getPendingEdits();
      if (edit) await edit;
      if (!current() || engine.getPendingEdits()) return;
      const revision = engine.getEditRevision();
      const unchanged = () =>
        current() && engine.getEditRevision() === revision && !engine.getPendingEdits();
      const annotations = await engine.listAnnotations();
      const marks = annotations.filter((a) => a.kind.type === "redact" && !a.kind.applied);
      if (!unchanged()) return;
      if (!marks.length) return send(annotations.length > 0);
      if (!notifyPendingRedactions(host, marks, action) || !unchanged()) return;
      await this.review({
        props,
        action,
        trigger,
        marks,
        signal: controller.signal,
        current,
        unchanged,
        send: () => send(annotations.length > marks.length),
      });
    } finally {
      this.pending = undefined;
    }
  }

  private async review({
    props,
    action,
    trigger,
    marks,
    signal,
    current,
    unchanged,
    send,
  }: {
    props: ViewerShellProps;
    action: PendingRedactionExportKind;
    trigger: HTMLButtonElement;
    marks: Annotation[];
    signal: AbortSignal;
    current: () => boolean;
    unchanged: () => boolean;
    send: () => void;
  }) {
    const host = this.host;
    const root = host.shadowRoot;
    if (!root) return;
    const engine = host.getEngine();
    const ui = props.messages;
    const canApply = () =>
      viewerPermissions(host).canModify && canApplyRedactions(marks, props.annotations.permissions);
    const names = {
      save: ui.savePdf,
      print: ui.print,
      extract: ui.extractPage,
      flatten: ui.flattenPdf,
      xfdf: ui.exportXfdf,
    };
    const choice = await requestActionConfirmation(root, {
      title: `${names[action]} · ${ui.pendingRedactionTitle.replace("{count}", String(marks.length))}`,
      message: canApply() ? ui.pendingRedactionMessage : ui.pendingRedactionKeep,
      action: ui.pendingRedactionContinue,
      apply: canApply() ? ui.pendingRedactionApply : undefined,
      cancel: ui.cancel,
      escapeHint: ui.a11yDialogEscapeHint,
      trigger,
      signal,
    });
    if (!choice || !unchanged()) return;
    if (choice === "apply") {
      if (!canApply()) return;
      const onlyOurEdits = redactionSnapshot(engine);
      // applyRedactions reports Worker errors through viewer-error.
      const result = await host.applyRedactions().catch(() => null);
      if (!result || !current()) return;
      const remaining = await engine.listAnnotations();
      if (!current()) return;
      if (
        !onlyOurEdits(1 + marks.length) ||
        result.appliedRegions < marks.length ||
        countPendingRedactions(remaining)
      ) {
        throw new VellumError("ANNOTATION_FAILED", ui.redactionExportStopped);
      }
    }

    send();
  }
}

import {
  type Annotation,
  countPendingRedactions,
  notifyPendingRedactions,
  type PendingRedactionExportKind,
  VellumError,
} from "@vellum-sdk/core";
import type { ReactiveController } from "lit";
import { requestActionConfirmation } from "../components/action-confirmation.js";
import type { ViewerShellProps } from "../components/viewer-shell.js";
import type { VellumViewerElement } from "../vellum-viewer.js";
import { canApplyRedactions, ownRedactionEdits, redactionSnapshot } from "./annotation-access.js";
import {
  buildXfdfExportScope,
  formatXfdfExportScopeMessage,
  hasActiveReviewFilters,
} from "./annotation-filter.js";
import { dispatchOperationError } from "./load-failure.js";
import { runInteractivePrint } from "./print-interactive.js";
import { confirmRemainingRedactionLocations } from "./redaction-remaining-review.js";
import {
  resolveRedactionSecurityExport,
  runExportWithSecurityDecision,
} from "./redaction-security-review.js";
import { type SaveKind, trackSave } from "./save-failure.js";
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
  private printAbort?: { controller: AbortController; epoch: number };

  constructor(private readonly host: VellumViewerElement) {
    host.addController(this);
  }

  hostDisconnected() {
    this.pending?.controller.abort();
    this.printAbort?.controller.abort();
  }

  hostUpdate() {
    if (this.pending && !this.pending.current()) this.pending.controller.abort();
    if (this.printAbort && this.host.getLoadEpoch() !== this.printAbort.epoch) {
      this.printAbort.controller.abort();
    }
  }

  actions(props: ViewerShellProps): ExportActions {
    const run = (
      action: PendingRedactionExportKind,
      trigger: HTMLButtonElement,
      send: (include: boolean, generic: boolean) => void,
      skipSecurityPrompt = false,
      extractPageIndex?: number,
      failed?: (error: unknown) => void,
    ) => {
      const generic =
        action === "print" ? this.host.genericPrintTitle : this.host.genericDownloadNames;
      void this.check(
        props,
        action,
        trigger,
        (include) => send(include, generic),
        skipSecurityPrompt,
        extractPageIndex,
      ).catch((error) => {
        failed?.(error);
        dispatchOperationError(this.host, error);
      });
    };
    const runSave = (kind: SaveKind, trigger: HTMLButtonElement, send: Parameters<typeof run>[2]) =>
      run(kind, trigger, send, false, undefined, trackSave(this.host, kind));
    return {
      onSavePdf: (b) =>
        runSave("save", b, (include, generic) => props.onSavePdf(b, include, generic)),
      onEncryptSave: (opts, b) => {
        // Report invalid input synchronously, before offering irreversible changes.
        if (!opts.userPassword && !opts.ownerPassword) return props.onEncryptSave?.(opts, b);
        run(
          "save",
          b,
          (include, generic) => props.onEncryptSave?.(opts, b, include, generic),
          true,
        );
      },
      onFlattenPdf: (b) => runSave("flatten", b, (_, generic) => props.onFlattenPdf(b, generic)),
      onPrint: (b) =>
        run("print", b, (_, generic) => {
          const useGeneric = generic || this.host.genericPrintTitle;
          if (!this.host.shadowRoot) return props.onPrint(b, useGeneric);
          this.printAbort?.controller.abort();
          const controller = new AbortController();
          const epoch = this.host.getLoadEpoch();
          this.printAbort = { controller, epoch };
          void runInteractivePrint(this.host, {
            rotation: props.viewerState.rotation,
            genericPrintTitle: useGeneric,
            trigger: b,
            signal: controller.signal,
          })
            .catch((error) => dispatchOperationError(this.host, error))
            .finally(() => {
              if (this.printAbort?.controller === controller) this.printAbort = undefined;
            });
        }),
      onExtractPage: (page, b) =>
        run("extract", b, (_, generic) => props.onExtractPage(page, b, generic), false, page),
      onExportXfdf: (b) => run("xfdf", b, () => props.onExportXfdf(b)),
    };
  }

  private async check(
    props: ViewerShellProps,
    action: PendingRedactionExportKind,
    trigger: HTMLButtonElement,
    send: (include: boolean) => void,
    skipSecurityPrompt = false,
    extractPageIndex?: number,
  ) {
    const { host } = this;
    const root = host.shadowRoot;
    const doc = props.viewerState.document;
    if (!root || !doc || this.pending || trigger.disabled || !canExport(host, action)) return;
    if (doc.mimeType !== "application/pdf") {
      if (action === "xfdf") return;
      return send(false);
    }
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
      const reviewed = await this.maybeReviewRedactions({
        props,
        action,
        trigger,
        marks,
        annotations,
        signal: controller.signal,
        current,
        unchanged,
      });
      if (!reviewed) return;
      const allowRemaining = await confirmRemainingRedactionLocations({
        host,
        props,
        action,
        trigger,
        signal: controller.signal,
        unchanged,
      });
      if (!allowRemaining) return;
      const include = reviewed.annotations.length > reviewed.excludedPending;
      const handledSecurity = await this.handleRemovedSecurity({
        props,
        action,
        trigger,
        signal: controller.signal,
        unchanged,
        skipSecurityPrompt,
        include,
        extractPageIndex,
      });
      if (handledSecurity) return;
      if (action === "xfdf") {
        const ok = await this.confirmXfdfScope({
          props,
          annotations: reviewed.annotations,
          trigger,
          signal: controller.signal,
          current,
          setGuard: (guard) => {
            this.pending = { controller, current: guard };
          },
        });
        if (!ok) return;
      }
      send(include);
    } finally {
      this.pending = undefined;
    }
  }

  private async handleRemovedSecurity(args: {
    props: ViewerShellProps;
    action: PendingRedactionExportKind;
    trigger: HTMLButtonElement;
    signal: AbortSignal;
    unchanged: () => boolean;
    skipSecurityPrompt: boolean;
    include: boolean;
    extractPageIndex?: number;
  }): Promise<boolean> {
    const decision = await resolveRedactionSecurityExport({
      host: this.host,
      props: args.props,
      action: args.action,
      trigger: args.trigger,
      signal: args.signal,
      unchanged: args.unchanged,
      skipPrompt: args.skipSecurityPrompt,
    });
    if (decision.kind === "cancel") return true;
    if (decision.kind === "apply" && ["save", "flatten", "extract"].includes(args.action)) {
      await runExportWithSecurityDecision({
        host: this.host,
        messages: args.props.messages,
        action: args.action as "save" | "flatten" | "extract",
        decision: decision.options,
        includeAnnotations: args.include,
        generic: this.host.genericDownloadNames,
        pageIndex: args.extractPageIndex,
      });
      return true;
    }
    return false;
  }

  private async maybeReviewRedactions(args: {
    props: ViewerShellProps;
    action: PendingRedactionExportKind;
    trigger: HTMLButtonElement;
    marks: Annotation[];
    annotations: Annotation[];
    signal: AbortSignal;
    current: () => boolean;
    unchanged: () => boolean;
  }): Promise<{ annotations: Annotation[]; excludedPending: number } | null> {
    if (!args.marks.length) return { annotations: args.annotations, excludedPending: 0 };
    if (!notifyPendingRedactions(this.host, args.marks, args.action) || !args.unchanged()) {
      return null;
    }
    return this.review(args);
  }

  private async review({
    props,
    action,
    trigger,
    marks,
    annotations,
    signal,
    current,
    unchanged,
  }: {
    props: ViewerShellProps;
    action: PendingRedactionExportKind;
    trigger: HTMLButtonElement;
    marks: Annotation[];
    annotations: Annotation[];
    signal: AbortSignal;
    current: () => boolean;
    unchanged: () => boolean;
  }): Promise<{ annotations: Annotation[]; excludedPending: number } | null> {
    const host = this.host;
    const root = host.shadowRoot;
    if (!root) return null;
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
    if (!choice || !unchanged()) return null;
    if (choice === "apply") {
      if (!canApply()) return null;
      const onlyOurEdits = redactionSnapshot(engine);
      // applyRedactions reports Worker errors through viewer-error.
      const result = await host.applyRedactions().catch(() => null);
      if (!result || !current()) return null;
      const remaining = await engine.listAnnotations();
      if (!current()) return null;
      if (
        !onlyOurEdits(ownRedactionEdits(result)) ||
        result.appliedRegions < marks.length ||
        countPendingRedactions(remaining)
      ) {
        throw new VellumError("ANNOTATION_FAILED", ui.redactionExportStopped);
      }
      return { annotations: remaining, excludedPending: 0 };
    }
    return { annotations, excludedPending: marks.length };
  }

  private async confirmXfdfScope({
    props,
    annotations,
    trigger,
    signal,
    current,
    setGuard,
  }: {
    props: ViewerShellProps;
    annotations: Annotation[];
    trigger: HTMLButtonElement;
    signal: AbortSignal;
    current: () => boolean;
    setGuard: (guard: () => boolean) => void;
  }): Promise<boolean> {
    const filter = {
      filterType: props.annotations.filterType,
      filterStatus: props.annotations.filterStatus,
      filterAuthor: props.annotations.filterAuthor,
    };
    if (!hasActiveReviewFilters(filter)) return true;
    const root = this.host.shadowRoot;
    if (!root) return false;
    const engine = this.host.getEngine();
    const revision = engine.getEditRevision();
    const initialScope = buildXfdfExportScope(annotations, filter);
    const sameFilter = () =>
      props.annotations.filterType === filter.filterType &&
      props.annotations.filterStatus === filter.filterStatus &&
      props.annotations.filterAuthor === filter.filterAuthor;
    const stillValid = () =>
      current() &&
      engine.getEditRevision() === revision &&
      !engine.getPendingEdits() &&
      sameFilter();
    setGuard(stillValid);
    const ui = props.messages;
    const confirmed = await requestActionConfirmation(root, {
      title: ui.xfdfFilterExportConfirmTitle,
      message: formatXfdfExportScopeMessage(ui, initialScope),
      action: ui.exportXfdf,
      cancel: ui.cancel,
      escapeHint: ui.a11yDialogEscapeHint,
      trigger,
      signal,
    });
    if (!confirmed || !stillValid()) return false;
    const fresh = await engine.listAnnotations();
    if (!stillValid()) return false;
    const freshScope = buildXfdfExportScope(fresh, filter);
    return freshScope.scopeKey === initialScope.scopeKey;
  }
}

import {
  type PendingRedactionExportKind,
  type RedactionRemovedSecurityInfo,
  type SaveDocumentOptions,
  toVellumError,
  type VellumUiMessages,
} from "@vellum-sdk/core";
import { requestActionConfirmation } from "../components/action-confirmation.js";
import {
  requestModalEncryptionOptions,
  requestRedactionSecurityChoice,
  showRedactionSecurityError,
} from "../components/redaction-security-dialog.js";
import type { ViewerShellProps } from "../components/viewer-shell.js";
import type { VellumViewerElement } from "../vellum-viewer.js";
import { runPdfSave } from "./document-io.js";
import { dispatchOperationError, isAllowBreakingSignaturesError } from "./load-failure.js";
import { startSave } from "./save-failure.js";

export type SecurityExportDecision =
  | { kind: "none" }
  | { kind: "cancel" }
  | { kind: "apply"; options: Pick<SaveDocumentOptions, "encryption" | "removeSecurity"> };

async function promptForSecurityInfo(args: {
  host: VellumViewerElement;
  props: ViewerShellProps;
  root: ShadowRoot;
  info: RedactionRemovedSecurityInfo;
  trigger: HTMLButtonElement;
  signal: AbortSignal;
  unchanged: () => boolean;
  title?: string;
  message?: string;
}): Promise<SecurityExportDecision> {
  const { host, props, root, info, trigger, signal, unchanged, title, message } = args;
  const messages: VellumUiMessages = props.messages;
  const choice = await requestRedactionSecurityChoice(root, {
    messages,
    trigger,
    signal,
    title,
    message,
  });
  if (!unchanged() || choice === "cancel") return { kind: "cancel" };
  if (choice === "remove-security") {
    return { kind: "apply", options: { removeSecurity: true } };
  }
  try {
    const enc = await requestModalEncryptionOptions(root, info, {
      messages,
      trigger,
      signal,
      trustedTypesPolicy: props.trustedTypesPolicy,
    });
    if (!unchanged() || !enc) return { kind: "cancel" };
    return { kind: "apply", options: { encryption: enc } };
  } catch (err) {
    const error = toVellumError(err);
    if (props.onModuleError) props.onModuleError(error);
    else dispatchOperationError(host, error);
    await showRedactionSecurityError(root, { messages, trigger, signal });
    return { kind: "cancel" };
  }
}

/**
 * Prompts sequentially after `remaining-redaction-dialog` whenever a PDF whose existing
 * security was removed during redaction is about to be saved, flattened, or extracted,
 * or when an encrypted PDF whose session cannot auto-preserve encryption is extracted (#3977, #4003, #4040).
 */
export async function resolveRedactionSecurityExport(args: {
  host: VellumViewerElement;
  props: ViewerShellProps;
  action: PendingRedactionExportKind;
  trigger: HTMLButtonElement;
  signal: AbortSignal;
  unchanged: () => boolean;
  skipPrompt?: boolean;
}): Promise<SecurityExportDecision> {
  const { host, props, action, trigger, signal, unchanged, skipPrompt } = args;
  if (skipPrompt || (action !== "save" && action !== "flatten" && action !== "extract")) {
    return { kind: "none" };
  }
  const root = host.shadowRoot;
  const removed = host.getEngine().getRemovedRedactionSecurity();
  if (removed) {
    if (!root) return { kind: "cancel" };
    return promptForSecurityInfo({ host, props, root, info: removed, trigger, signal, unchanged });
  }
  if (action === "extract") {
    const doc = props.viewerState.document;
    if (doc?.encryption && doc.canPreserveEncryption === false) {
      if (!root) return { kind: "cancel" };
      return promptForSecurityInfo({
        host,
        props,
        root,
        info: doc.encryption,
        trigger,
        signal,
        unchanged,
        title: props.messages.extractSecurityRemovedTitle,
        message: props.messages.extractSecurityRemovedMessage,
      });
    }
  }
  return { kind: "none" };
}

export async function confirmSignedSave(
  root: DocumentFragment | HTMLElement | null | undefined,
  messages: VellumUiMessages,
): Promise<boolean> {
  if (typeof ShadowRoot !== "undefined" && root instanceof ShadowRoot && root.isConnected) {
    const trigger =
      (root.activeElement instanceof HTMLElement ? root.activeElement : null) ??
      root.querySelector<HTMLElement>("button");
    if (trigger) {
      return requestActionConfirmation(root, {
        title: messages.savePdf,
        message: messages.signedSaveConfirm,
        action: messages.savePdf,
        cancel: messages.cancel,
        escapeHint: messages.a11yDialogEscapeHint,
        trigger,
        signal: new AbortController().signal,
      });
    }
  }
  return typeof window !== "undefined" && typeof window.confirm === "function"
    ? window.confirm(messages.signedSaveConfirm)
    : false;
}

async function saveWithSigConfirm(
  host: VellumViewerElement,
  messages: VellumUiMessages,
  engine: ReturnType<VellumViewerElement["getEngine"]>,
  saveOpts: SaveDocumentOptions,
): Promise<Uint8Array> {
  try {
    return await engine.saveDocument(saveOpts);
  } catch (err) {
    if (!isAllowBreakingSignaturesError(err)) throw err;
    if (!(await confirmSignedSave(host.shadowRoot, messages))) throw err;
    return engine.saveDocument({ ...saveOpts, allowBreakingSignatures: true });
  }
}

/**
 * Executes a guarded save, flatten, or page-extract export using the user's explicit
 * security decision from `resolveRedactionSecurityExport` (#3977).
 */
export async function runExportWithSecurityDecision(args: {
  host: VellumViewerElement;
  messages: VellumUiMessages;
  action: "save" | "flatten" | "extract";
  decision: Pick<SaveDocumentOptions, "encryption" | "removeSecurity">;
  includeAnnotations: boolean;
  generic: boolean;
  pageIndex?: number;
}): Promise<void> {
  const { host, messages, action, decision, includeAnnotations, generic, pageIndex } = args;
  const engine = host.getEngine();
  const ctx = {
    host,
    getEngine: () => engine,
    getViewerState: () => engine.getState(),
  };
  const onError = (err: unknown) => dispatchOperationError(host, err);
  if (action === "extract") {
    const idx = pageIndex ?? 0;
    await runPdfSave(
      ctx,
      () => engine.extractPages([idx], decision),
      { pageIndex: idx },
      onError,
      generic,
    );
    return;
  }
  const saveOpts: SaveDocumentOptions = {
    ...decision,
    ...(action === "flatten" ? { flatten: true } : {}),
    ...(includeAnnotations && action !== "flatten" ? { includeAnnotations: true } : {}),
  };
  const copy = decision.encryption ? "encrypted" : action === "flatten" ? "flattened" : "edited";
  await runPdfSave(
    ctx,
    () => saveWithSigConfirm(host, messages, engine, saveOpts),
    copy,
    startSave(host, action, onError),
    generic,
  );
}

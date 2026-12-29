import {
  type PdfEncryptionAlgorithm,
  type PendingRedactionExportKind,
  type RedactionRemovedSecurityInfo,
  type SaveDocumentOptions,
  toVellumError,
  VellumError,
  type VellumUiMessages,
} from "@vellum/core";
import {
  requestModalEncryptionOptions,
  requestRedactionSecurityChoice,
  showRedactionSecurityError,
} from "../components/redaction-security-dialog.js";
import type { ViewerShellProps } from "../components/viewer-shell.js";
import type { VellumViewerElement } from "../vellum-viewer.js";
import { runPdfSave } from "./document-io.js";
import { dispatchOperationError } from "./load-failure.js";

export type SecurityExportDecision =
  | { kind: "none" }
  | { kind: "cancel" }
  | { kind: "apply"; options: Pick<SaveDocumentOptions, "encryption" | "removeSecurity"> };

function parseRemovedSecurityFromDetails(
  details: Record<string, string | number> | undefined,
): RedactionRemovedSecurityInfo {
  const algRaw = String(details?.algorithm ?? "aes-256");
  const algorithm: PdfEncryptionAlgorithm =
    algRaw === "rc4-128" || algRaw === "aes-128" || algRaw === "aes-256" ? algRaw : "aes-256";
  const parsedFlags = Number.parseInt(String(details?.permissionFlags ?? "-4"), 10);
  const permissionFlags = Number.isFinite(parsedFlags) ? parsedFlags | 0 : -4;
  return {
    algorithm,
    permissionFlags,
    permissions: {
      print: (permissionFlags & 4) !== 0,
      modify: (permissionFlags & 8) !== 0,
      copy: (permissionFlags & 16) !== 0,
      annotate: (permissionFlags & 32) !== 0,
    },
    hasRestrictions: details?.hasRestrictions === "true" || (permissionFlags & 0x0f3c) !== 0x0f3c,
  };
}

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
 * security was removed during redaction is about to be saved, flattened, or extracted (#3977, #4003).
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
  const removed = host.getEngine().getRemovedRedactionSecurity();
  if (!removed) return { kind: "none" };
  const root = host.shadowRoot;
  if (!root) return { kind: "cancel" };
  return promptForSecurityInfo({ host, props, root, info: removed, trigger, signal, unchanged });
}

/**
 * Extracts a page from an encrypted PDF whose session has no redaction-removed state (#4004).
 * User-password sessions extract automatically with preserved encryption/`/P`; password-free
 * restricted and owner-password sessions prompt for a new password or unprotected extraction.
 */
export async function tryEncryptedPageExtract(args: {
  host: VellumViewerElement;
  props: ViewerShellProps;
  trigger: HTMLButtonElement;
  signal: AbortSignal;
  unchanged: () => boolean;
  pageIndex: number;
  generic: boolean;
}): Promise<boolean> {
  const { host, props, trigger, signal, unchanged, pageIndex, generic } = args;
  const engine = host.getEngine();
  const root = host.shadowRoot;
  if (!root) return true;
  try {
    const bytes = await engine.extractPages([pageIndex]);
    if (!unchanged()) return true;
    await runPdfSave(
      { host, getEngine: () => engine, getViewerState: () => engine.getState() },
      async () => bytes,
      { pageIndex },
      (err) => dispatchOperationError(host, err),
      generic,
    );
    return true;
  } catch (err) {
    if (!(err instanceof VellumError) || err.details?.requiresOwnerPasswordDecision !== "true") {
      dispatchOperationError(host, err);
      return true;
    }
    if (!unchanged()) return true;
    const info = parseRemovedSecurityFromDetails(err.details);
    const decision = await promptForSecurityInfo({
      host,
      props,
      root,
      info,
      trigger,
      signal,
      unchanged,
      title: props.messages.extractSecurityRemovedTitle,
      message: props.messages.extractSecurityRemovedMessage,
    });
    if (decision.kind === "apply") {
      await runExportWithSecurityDecision({
        host,
        messages: props.messages,
        action: "extract",
        decision: decision.options,
        includeAnnotations: false,
        generic,
        pageIndex,
      });
    }
    return true;
  }
}

async function saveWithSigConfirm(
  engine: ReturnType<VellumViewerElement["getEngine"]>,
  saveOpts: SaveDocumentOptions,
  confirmMsg: string,
): Promise<Uint8Array> {
  try {
    return await engine.saveDocument(saveOpts);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes("allowBreakingSignatures")) throw err;
    const ok = typeof window !== "undefined" && window.confirm(confirmMsg);
    if (!ok) throw err;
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
    () => saveWithSigConfirm(engine, saveOpts, messages.signedSaveConfirm),
    copy,
    onError,
    generic,
  );
}

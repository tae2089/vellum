import type { RedactionRemovedSecurityInfo } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import { encryptPdfBytes } from "../pdf-encryption.js";
import {
  inspectPdfEncryption,
  isOpenedWithOwnerPassword,
  type OriginalEncryptionInfo,
} from "../pdf-encryption-inspect.js";
import { detectPdfEncryptionState } from "../pdf-object-parser.js";
import { pdfHasSignatureByteRange } from "../pdf-trailer-resolve.js";
import type { SaveDocumentOptions } from "../save-types.js";
import type { PdfiumRuntime } from "./pdfium-runtime.js";

export interface RuntimeRedactionSecurityState {
  removedSecurity: OriginalEncryptionInfo | null;
  hadOriginalSignatures: boolean;
}

const securityByRuntime = new WeakMap<object, RuntimeRedactionSecurityState>();

export function getRuntimeSecurityState(runtime: PdfiumRuntime): RuntimeRedactionSecurityState {
  return (
    securityByRuntime.get(runtime) ?? {
      removedSecurity: null,
      hadOriginalSignatures: false,
    }
  );
}

export function setRuntimeSecurityState(
  runtime: PdfiumRuntime,
  state: RuntimeRedactionSecurityState | null,
): void {
  if (!state || (!state.removedSecurity && !state.hadOriginalSignatures)) {
    securityByRuntime.delete(runtime);
    return;
  }
  securityByRuntime.set(runtime, {
    removedSecurity: state.removedSecurity ? { ...state.removedSecurity } : null,
    hadOriginalSignatures: state.hadOriginalSignatures,
  });
}

export function clearRuntimeRemovedSecurity(runtime: PdfiumRuntime): void {
  securityByRuntime.delete(runtime);
}

export function getRuntimeRemovedSecurity(runtime: PdfiumRuntime): OriginalEncryptionInfo | null {
  return securityByRuntime.get(runtime)?.removedSecurity ?? null;
}

export function hadRuntimeOriginalSignatures(runtime: PdfiumRuntime): boolean {
  return securityByRuntime.get(runtime)?.hadOriginalSignatures === true;
}

export function toRemovedSecurityInfo(info: OriginalEncryptionInfo): RedactionRemovedSecurityInfo {
  return {
    algorithm: info.algorithm,
    permissions: { ...info.permissions },
    permissionFlags: info.permissionFlags,
    hasRestrictions: info.hasRestrictions,
  };
}

/**
 * Throws if existing encryption was removed during redaction and the caller did not
 * explicitly choose `options.encryption` or `options.removeSecurity: true` (#3977).
 */
export function assertRedactionSecuritySaveDecision(
  runtime: PdfiumRuntime,
  options?: Pick<SaveDocumentOptions, "encryption" | "removeSecurity" | "workspaceBaseline">,
): void {
  if (options?.workspaceBaseline === true) return;
  const removed = getRuntimeRemovedSecurity(runtime);
  if (!removed) return;
  if (options?.encryption || options?.removeSecurity === true) return;
  throw new VellumError(
    "PAGE_OPERATION_FAILED",
    "Existing PDF security was removed during redaction. Pass options.encryption to set a new password or options.removeSecurity: true to save without security.",
    {
      details: {
        requiresRedactionSecurityDecision: "true",
        algorithm: removed.algorithm,
        permissionFlags: String(removed.permissionFlags),
      },
    },
  );
}

export interface PreRedactSecurityContext {
  wasEncrypted: boolean;
  beforePassword: string | undefined;
  origEnc: OriginalEncryptionInfo | null;
  canAutoReEncrypt: boolean;
  hadSigs: boolean;
  prevState: RuntimeRedactionSecurityState;
}

export function capturePreRedactSecurityContext(
  runtime: PdfiumRuntime,
  beforeBytes: Uint8Array,
): PreRedactSecurityContext {
  const beforePassword = runtime.getPassword();
  const prevState = getRuntimeSecurityState(runtime);
  const wasEncrypted = detectPdfEncryptionState(beforeBytes) === "encrypted";
  if (!wasEncrypted) {
    return {
      wasEncrypted: false,
      beforePassword,
      origEnc: prevState.removedSecurity,
      canAutoReEncrypt: false,
      hadSigs: prevState.hadOriginalSignatures || pdfHasSignatureByteRange(beforeBytes),
      prevState,
    };
  }
  const origEnc = inspectPdfEncryption(beforeBytes);
  const canAutoReEncrypt = Boolean(
    beforePassword && !isOpenedWithOwnerPassword(beforeBytes, beforePassword),
  );
  return {
    wasEncrypted: true,
    beforePassword,
    origEnc,
    canAutoReEncrypt,
    hadSigs: pdfHasSignatureByteRange(beforeBytes),
    prevState,
  };
}

export function defaultFallbackEncryptionInfo(): OriginalEncryptionInfo {
  return {
    algorithm: "aes-256",
    permissions: { print: true, modify: false, copy: true, annotate: false },
    permissionFlags: -4,
    hasRestrictions: false,
  };
}

export function handleRedactionSecurityRequest(
  runtime: PdfiumRuntime,
  request: import("./protocol.js").WorkerRequest,
): import("./protocol.js").WorkerResponse | null {
  if (request.type !== "setRedactionSecurityState") return null;
  setRuntimeSecurityState(runtime, {
    removedSecurity: request.removedSecurity ?? null,
    hadOriginalSignatures: request.hadOriginalSignatures === true,
  });
  return { id: request.id, ok: true, type: "setRedactionSecurityState" };
}

export function applyPostRedactSecurityReload(
  runtime: PdfiumRuntime,
  secCtx: PreRedactSecurityContext,
  postBytes: Uint8Array,
  savedBytes: Uint8Array,
  result: import("../annotation-types.js").RedactionResult,
): void {
  if (secCtx.wasEncrypted && secCtx.canAutoReEncrypt && secCtx.beforePassword) {
    const encInfo = secCtx.origEnc ?? defaultFallbackEncryptionInfo();
    const reEncrypted = encryptPdfBytes(postBytes, {
      userPassword: secCtx.beforePassword,
      algorithm: encInfo.algorithm,
      permissions: encInfo.permissions,
      rawPermissionFlags: encInfo.permissionFlags,
    }).bytes;
    runtime.reloadPdfBytesPreservingState(reEncrypted, secCtx.beforePassword);
    return;
  }
  if (postBytes !== savedBytes) runtime.reloadPdfBytesPreservingState(postBytes, null);
  const removed = secCtx.wasEncrypted
    ? (secCtx.origEnc ?? defaultFallbackEncryptionInfo())
    : getRuntimeRemovedSecurity(runtime);
  if (!removed) return;
  if (secCtx.wasEncrypted) {
    setRuntimeSecurityState(runtime, {
      removedSecurity: removed,
      hadOriginalSignatures: secCtx.hadSigs,
    });
  }
  result.securityRemoved = true;
  result.originalEncryption = toRemovedSecurityInfo(removed);
}

export function restoreAfterFailedRedaction(
  runtime: PdfiumRuntime,
  beforeBytes: Uint8Array,
  secCtx: PreRedactSecurityContext,
): boolean {
  setRuntimeSecurityState(runtime, secCtx.prevState);
  try {
    runtime.reloadPdfBytesPreservingState(beforeBytes, secCtx.beforePassword ?? null);
    return true;
  } catch {
    return false;
  }
}

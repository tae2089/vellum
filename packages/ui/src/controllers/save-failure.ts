import { VellumError } from "@vellum-sdk/core";
import { isAllowBreakingSignaturesError, isWorkerAbortedCode } from "./load-failure.js";

export type SaveKind = "save" | "flatten";

type SaveHost = object & { getLoadEpoch?(): number; requestUpdate?(): void };

const failures = new WeakMap<object, { kind: SaveKind; epoch: number | undefined }>();

/** The save that failed on the document that is open now, until it is dismissed or tried again. */
export function getSaveFailure(host: SaveHost): SaveKind | undefined {
  const failure = failures.get(host);
  return failure && failure.epoch === host.getLoadEpoch?.() ? failure.kind : undefined;
}

export function clearSaveFailure(host: SaveHost): void {
  if (failures.delete(host)) host.requestUpdate?.();
}

/**
 * Follows one save the user asked for. The returned function records its failure, unless another
 * document was opened meanwhile, the user chose to keep the signatures, or the document itself was
 * interrupted, which has its own notice.
 */
export function trackSave(host: SaveHost, kind: SaveKind): (error: unknown) => void {
  const epoch = host.getLoadEpoch?.();
  return (error) => {
    if (epoch !== host.getLoadEpoch?.()) return;
    if (isAllowBreakingSignaturesError(error)) return;
    if (error instanceof VellumError && isWorkerAbortedCode(error.code)) return;
    failures.set(host, { kind, epoch });
    host.requestUpdate?.();
  };
}

/** Starts a save: the last failure is settled, and a new one also reaches `onError`. */
export function startSave(
  host: SaveHost,
  kind: SaveKind,
  onError: (error: unknown) => void,
): (error: unknown) => void {
  clearSaveFailure(host);
  const failed = trackSave(host, kind);
  return (error) => {
    failed(error);
    onError(error);
  };
}

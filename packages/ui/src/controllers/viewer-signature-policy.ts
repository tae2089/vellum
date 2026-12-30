import type { PdfSignatureReport, VellumEngine } from "@vellum-sdk/core";

export interface ViewerSignaturePolicyHost {
  minRsaKeyBits?: number;
  minEcKeyBits?: number;
  requireRevocationCheck?: boolean;
  viewerState?: { document?: { mimeType?: string } | null; loading?: boolean };
  signatureReport: PdfSignatureReport | null;
}

/** Reads explicit signature policy options configured on `<vellum-viewer>`. */
export function readViewerSignaturePolicy(host: ViewerSignaturePolicyHost) {
  const out: {
    minRsaKeyBits?: number;
    minEcKeyBits?: number;
    requireRevocationCheck?: boolean;
  } = {};
  if (host.minRsaKeyBits !== undefined) out.minRsaKeyBits = host.minRsaKeyBits;
  if (host.minEcKeyBits !== undefined) out.minEcKeyBits = host.minEcKeyBits;
  if (host.requireRevocationCheck) out.requireRevocationCheck = true;
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Connects `<vellum-viewer>` signature policy getters to its engine instance. */
export function attachViewerSignaturePolicy(
  host: ViewerSignaturePolicyHost,
  engine: VellumEngine,
): void {
  const withHook = engine as VellumEngine & {
    setSignaturePolicySource?: (
      source?: () => ReturnType<typeof readViewerSignaturePolicy>,
    ) => void;
  };
  withHook.setSignaturePolicySource?.(() => readViewerSignaturePolicy(host));
}

/** Re-verifies the active PDF when signature policy properties change after load. */
export function syncViewerSignaturePolicy(
  host: ViewerSignaturePolicyHost,
  changed: Map<string, unknown>,
  engine: VellumEngine,
  isCurrent: () => boolean,
  applyReport: (report: PdfSignatureReport) => void,
): void {
  if (
    !changed.has("minRsaKeyBits") &&
    !changed.has("minEcKeyBits") &&
    !changed.has("requireRevocationCheck")
  ) {
    return;
  }
  if (host.viewerState?.loading || host.viewerState?.document?.mimeType !== "application/pdf") {
    return;
  }
  const overrides: {
    minRsaKeyBits?: number;
    minEcKeyBits?: number;
    requireRevocationCheck?: boolean;
  } = {};
  if (host.minRsaKeyBits !== undefined) overrides.minRsaKeyBits = host.minRsaKeyBits;
  if (host.minEcKeyBits !== undefined) overrides.minEcKeyBits = host.minEcKeyBits;
  if (changed.has("requireRevocationCheck") || host.requireRevocationCheck === true) {
    overrides.requireRevocationCheck = Boolean(host.requireRevocationCheck);
  }
  void engine.verifySignatures(overrides).then((report) => {
    if (isCurrent()) applyReport(report);
  });
}

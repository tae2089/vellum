import type { PdfSignatureInfo, PdfSignatureReport, VellumUiMessages } from "@vellum/core";
import { html, nothing, type TemplateResult } from "lit";

function isRevoked(sig: PdfSignatureInfo): boolean {
  return sig.revocationStatus === "revoked" || sig.status === "certificate_revoked";
}

function isCryptoInvalid(sig: PdfSignatureInfo): boolean {
  return sig.status === "invalid_digest" || sig.status === "invalid_signature";
}

function isUntrustedChain(sig: PdfSignatureInfo): boolean {
  return Boolean(
    sig.chainStatus && sig.chainStatus !== "trusted_ca" && sig.chainStatus !== "no_certificate",
  );
}

function statusLabel(sig: PdfSignatureInfo, messages: VellumUiMessages): string {
  if (isRevoked(sig)) return messages.signatureRevoked;
  if (isCryptoInvalid(sig)) return messages.signatureInvalid;
  if (sig.cryptographicallyVerified === true && !isUntrustedChain(sig)) {
    return messages.signatureValid;
  }
  if (sig.status === "valid" && isUntrustedChain(sig)) {
    return messages.signatureUnverified;
  }
  if (sig.status === "unverified" || sig.status === "valid_structure") {
    return messages.signatureUnverified;
  }
  if (sig.status === "modified_after_signing") return messages.signatureModified;
  return messages.signatureInvalid;
}

function resolveBadgeAppearance(
  report: PdfSignatureReport,
  messages: VellumUiMessages,
): { tone: string; label: string } {
  const hasRevoked = report.signatures.some(isRevoked);
  if (hasRevoked) return { tone: "warn", label: messages.signatureRevoked };
  const hasInvalid = report.signatures.some(isCryptoInvalid);
  if (hasInvalid) return { tone: "warn", label: messages.signatureInvalid };
  const hasUntrusted = report.signatures.some(isUntrustedChain);
  if (report.allCryptographicallyVerified === true && !hasUntrusted) {
    return { tone: "ok", label: messages.signatureValid };
  }
  if (report.allValidStructure || (report.allCryptographicallyVerified && hasUntrusted)) {
    return { tone: "neutral", label: messages.signatureUnverified };
  }
  return { tone: "warn", label: messages.signatureModified };
}

export function renderSignatureBadge(
  report: PdfSignatureReport | null,
  open: boolean,
  messages: VellumUiMessages,
  onToggle: () => void,
): TemplateResult | typeof nothing {
  if (!report?.hasSignatures) {
    return nothing;
  }
  const { tone, label } = resolveBadgeAppearance(report, messages);
  return html`
    <button
      class="badge sig-badge ${tone}"
      data-action="toggle-signature-panel"
      aria-expanded=${open ? "true" : "false"}
      @click=${onToggle}
    >
      ${label} (${report.signatures.length})
    </button>
  `;
}

function renderRevocationMeta(sig: PdfSignatureInfo, messages: VellumUiMessages): TemplateResult {
  const status = sig.revocationStatus ?? "not_checked";
  if (status === "not_checked") {
    return html`<span data-revocation-status="not_checked">${messages.signatureRevocation}: ${messages.signatureRevocationNotChecked}</span>`;
  }
  if (status === "unknown") {
    const reason = sig.revocationReason ? ` · ${sig.revocationReason}` : "";
    return html`<span data-revocation-status="unknown">${messages.signatureRevocation}: ${messages.signatureRevocationUnknown}${reason}</span>`;
  }
  const src =
    sig.revocationSource && sig.revocationSource !== "none" ? ` (${sig.revocationSource})` : "";
  const reason = sig.revocationReason ? ` · ${sig.revocationReason}` : "";
  return html`<span data-revocation-status=${status}>${messages.signatureRevocation}: ${status}${src}${reason}</span>`;
}

function renderKeyStrengthWarning(
  sig: PdfSignatureInfo,
  messages: VellumUiMessages,
): TemplateResult | typeof nothing {
  if (!sig.certificate?.weakKey) return nothing;
  const detail = sig.certificate.keyAlgorithm
    ? ` (${sig.certificate.keyAlgorithm} ${sig.certificate.keyBits ?? "?"}-bit)`
    : "";
  return html`<span data-weak-key="true" class="sig-weak-key">⚠ ${messages.signatureWeakKey}${detail}</span>`;
}

export function renderSignaturePopover(
  report: PdfSignatureReport | null,
  open: boolean,
  messages: VellumUiMessages,
  onClose: () => void,
): TemplateResult | typeof nothing {
  if (!open || !report?.hasSignatures) {
    return nothing;
  }
  return html`
    <div
      class="sig-panel"
      role="region"
      aria-label=${messages.signatureDetails}
    >
      <div class="sig-panel-header">
        <strong>${messages.signatureDetails} (${report.signatures.length})</strong>
        <button data-action="close-signature-panel" @click=${onClose}>${messages.close}</button>
      </div>
      <div class="sig-panel-list">
        ${report.signatures.map(
          (sig) => html`
            <div class="sig-item" data-sig-status=${sig.status}>
              <div class="sig-item-title">
                #${sig.index + 1} · ${statusLabel(sig, messages)}
              </div>
              <div class="sig-item-meta">
                <span>${messages.coversWholeDoc}: ${sig.coversWholeDocument ? messages.sigYes : messages.sigNo}</span>
                <span>${messages.sigBytes}: ${sig.contentsByteLength}</span>
                ${
                  sig.chainStatus
                    ? html`<span data-chain-status=${sig.chainStatus}>${messages.signatureChain}: ${sig.chainStatus}</span>`
                    : nothing
                }
                ${renderRevocationMeta(sig, messages)}
                ${renderKeyStrengthWarning(sig, messages)}
                ${
                  sig.timestampToken?.genTime
                    ? html`<span data-tsa-time=${sig.timestampToken.genTime}>${messages.signatureTimestamp}: ${sig.timestampToken.genTime}</span>`
                    : nothing
                }
                ${sig.ltvEnabled ? html`<span data-ltv="enabled">LTV</span>` : nothing}
              </div>
              ${
                sig.certificate
                  ? html`
                      <div class="sig-cert" data-cert-subject=${sig.certificate.subjectCn ?? ""}>
                        ${sig.cryptographicallyVerified === true ? messages.sigSigner : messages.sigUnverifiedSigner}:
                        ${sig.certificate.subjectCn ?? messages.sigUnknown} · ${messages.sigIssuer}:
                        ${sig.certificate.issuerCn ?? messages.sigUnknown}
                      </div>
                    `
                  : nothing
              }
              ${
                sig.digestSha256
                  ? html`
                      <div class="sig-digest">
                        <span>${messages.signedDigest}:</span>
                        <code>${sig.digestSha256}</code>
                      </div>
                    `
                  : nothing
              }
            </div>
          `,
        )}
      </div>
    </div>
  `;
}

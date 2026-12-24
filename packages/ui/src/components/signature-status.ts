import type { PdfSignatureInfo, PdfSignatureReport, VellumUiMessages } from "@vellum/core";
import { html, nothing, type TemplateResult } from "lit";

function statusLabel(sig: PdfSignatureInfo, messages: VellumUiMessages): string {
  if (sig.cryptographicallyVerified === true) return messages.signatureValid;
  if (sig.status === "unverified" || sig.status === "valid_structure") {
    return messages.signatureUnverified;
  }
  if (sig.status === "modified_after_signing") return messages.signatureModified;
  return messages.signatureInvalid;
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
  const cryptoOk = report.allCryptographicallyVerified === true;
  const structOk = report.allValidStructure;
  const tone = cryptoOk ? "ok" : structOk ? "neutral" : "warn";
  const label = cryptoOk
    ? messages.signatureValid
    : structOk
      ? messages.signatureUnverified
      : messages.signatureModified;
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
                <span>${messages.coversWholeDoc}: ${sig.coversWholeDocument ? "Yes" : "No"}</span>
                <span>Bytes: ${sig.contentsByteLength}</span>
                ${
                  sig.chainStatus
                    ? html`<span data-chain-status=${sig.chainStatus}>Chain: ${sig.chainStatus}</span>`
                    : nothing
                }
                ${sig.ltvEnabled ? html`<span data-ltv="enabled">LTV</span>` : nothing}
              </div>
              ${
                sig.certificate
                  ? html`
                      <div class="sig-cert" data-cert-subject=${sig.certificate.subjectCn ?? ""}>
                        ${sig.cryptographicallyVerified === true ? "Signer" : "Unverified Signer"}:
                        ${sig.certificate.subjectCn ?? "Unknown"} · Issuer:
                        ${sig.certificate.issuerCn ?? "Unknown"}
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

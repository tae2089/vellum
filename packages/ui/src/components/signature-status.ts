import {
  getMessages,
  type PdfSignatureInfo,
  type PdfSignatureReport,
  type VellumLocale,
  type VellumUiMessages,
} from "@vellum-sdk/core";
import { html, LitElement, nothing, type TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";
import { signatureStatusStyles } from "../styles/signature-status-styles.js";
import { touchTargetStyles } from "../styles/touch-target-styles.js";
import {
  type FailureCopy,
  getFailureCopy,
  isCryptoInvalid,
  isReportFailed,
  isRevocationPolicyUnmet,
  isRevoked,
  isSafeNonNegInt,
  isSafePosInt,
  isSigFailed,
  isUntrustedChain,
  type SignatureReportView,
} from "./signature-status-meta.js";

export type { SignatureReportView };

function statusLabel(
  sig: PdfSignatureInfo,
  messages: VellumUiMessages,
  copy: FailureCopy,
  policy?: SignatureReportView["appliedPolicy"],
): string {
  if (isSigFailed(sig)) return copy.verificationFailed;
  if (sig.status === "indeterminate") return copy.indeterminate;
  if (isRevoked(sig)) return messages.signatureRevoked;
  if (isCryptoInvalid(sig)) return messages.signatureInvalid;
  if (sig.status === "modified_after_signing") return messages.signatureModified;
  if (sig.certificate?.weakKey || isRevocationPolicyUnmet(sig, policy)) {
    return messages.signatureUnverified;
  }
  if (sig.cryptographicallyVerified === true && !isUntrustedChain(sig)) {
    return messages.signatureValid;
  }
  if (sig.status === "valid" || sig.status === "unverified" || sig.status === "valid_structure") {
    return messages.signatureUnverified;
  }
  return messages.signatureInvalid;
}

function isSummaryFullyVerified(report: SignatureReportView): boolean {
  if (isReportFailed(report) || report.allCryptographicallyVerified !== true) return false;
  if (report.signatures.length === 0) return false;
  return report.signatures.every(
    (s) =>
      s.cryptographicallyVerified === true &&
      !isSigFailed(s) &&
      s.status !== "indeterminate" &&
      !s.certificate?.weakKey &&
      !isUntrustedChain(s) &&
      !isRevocationPolicyUnmet(s, report.appliedPolicy),
  );
}

function resolveBadgeAppearance(
  report: SignatureReportView,
  messages: VellumUiMessages,
  copy: FailureCopy,
): { tone: string; label: string; state: string } {
  if (isReportFailed(report)) {
    return {
      tone: "warn sig-failed",
      label: copy.verificationFailed,
      state: "verification_failed",
    };
  }
  const failedCount = report.signatures.filter(isSigFailed).length;
  if (failedCount > 0) {
    const label =
      failedCount === report.signatures.length ? copy.verificationFailed : copy.partialFailure;
    return { tone: "warn sig-failed", label, state: "verification_failed" };
  }
  if (report.signatures.some(isRevoked)) {
    return { tone: "warn", label: messages.signatureRevoked, state: "revoked" };
  }
  if (report.signatures.some(isCryptoInvalid)) {
    return { tone: "warn", label: messages.signatureInvalid, state: "invalid" };
  }
  if (report.signatures.some((s) => s.status === "modified_after_signing")) {
    return { tone: "warn", label: messages.signatureModified, state: "modified" };
  }
  if (isSummaryFullyVerified(report)) {
    return { tone: "ok", label: messages.signatureValid, state: "valid" };
  }
  if (report.signatures.some((s) => s.status === "indeterminate")) {
    return { tone: "neutral", label: copy.indeterminate, state: "indeterminate" };
  }
  if (
    report.allValidStructure ||
    report.allCryptographicallyVerified ||
    report.signatures.some((s) => s.certificate?.weakKey || isUntrustedChain(s)) ||
    report.signatures.some((s) => isRevocationPolicyUnmet(s, report.appliedPolicy))
  ) {
    return { tone: "neutral", label: messages.signatureUnverified, state: "unverified" };
  }
  return { tone: "warn", label: messages.signatureModified, state: "modified" };
}

export function renderSignatureBadge(
  report: PdfSignatureReport | null,
  open: boolean,
  messages: VellumUiMessages,
  onToggle: () => void,
  locale?: VellumLocale,
): TemplateResult | typeof nothing {
  const view = report as SignatureReportView | null;
  if (!view || (!view.hasSignatures && !isReportFailed(view))) {
    return nothing;
  }
  const copy = getFailureCopy(messages, locale);
  const { tone, label, state } = resolveBadgeAppearance(view, messages, copy);
  const suffix = view.signatures.length > 0 ? ` (${view.signatures.length})` : "";
  return html`
    <button
      class="badge sig-badge ${tone}"
      data-action="toggle-signature-panel"
      data-sig-state=${state}
      aria-expanded=${open ? "true" : "false"}
      @click=${onToggle}
    >
      ${label}${suffix}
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
  const bits = isSafePosInt(sig.certificate.keyBits) ? sig.certificate.keyBits : "?";
  const detail = sig.certificate.keyAlgorithm
    ? ` (${sig.certificate.keyAlgorithm} ${bits}-bit)`
    : "";
  return html`<span data-weak-key="true" class="sig-weak-key">⚠ ${messages.signatureWeakKey}${detail}</span>`;
}

function renderPolicySummary(
  policy: SignatureReportView["appliedPolicy"],
  copy: FailureCopy,
): TemplateResult | typeof nothing {
  if (!policy) return nothing;
  const parts: string[] = [];
  if (policy.minRsaKeyBits !== undefined) {
    parts.push(`RSA >= ${isSafePosInt(policy.minRsaKeyBits) ? policy.minRsaKeyBits : "?"}-bit`);
  }
  if (policy.minEcKeyBits !== undefined) {
    parts.push(`EC >= ${isSafePosInt(policy.minEcKeyBits) ? policy.minEcKeyBits : "?"}-bit`);
  }
  if (policy.requireRevocationCheck) parts.push(copy.revocationRequired);
  if (parts.length === 0) return nothing;
  return html`<div class="sig-policy-summary" data-sig-policy="true">${copy.policyLabel}: ${parts.join(" · ")}</div>`;
}

function renderSignatureItem(
  sig: PdfSignatureInfo,
  messages: VellumUiMessages,
  copy: FailureCopy,
  policy: SignatureReportView["appliedPolicy"],
): TemplateResult {
  const sigNumber = isSafeNonNegInt(sig.index) ? sig.index + 1 : "?";
  const byteLen = isSafeNonNegInt(sig.contentsByteLength)
    ? sig.contentsByteLength
    : copy.indeterminate;
  const revPolicyUnmet = isRevocationPolicyUnmet(sig, policy);
  const certVerified =
    sig.cryptographicallyVerified === true &&
    !sig.certificate?.weakKey &&
    !revPolicyUnmet &&
    !isUntrustedChain(sig);
  return html`
    <div class="sig-item" data-sig-status=${sig.status}>
      <div class="sig-item-title">#${sigNumber} · ${statusLabel(sig, messages, copy, policy)}</div>
      ${
        isSigFailed(sig)
          ? html`<div class="sig-item-error" role="alert" data-sig-error="true">${copy.verificationFailedDetail}</div>`
          : nothing
      }
      ${
        sig.status === "indeterminate"
          ? html`<div class="sig-item-indeterminate" data-sig-indeterminate="true">${copy.invalidFieldNotice}</div>`
          : nothing
      }
      ${
        revPolicyUnmet
          ? html`<div class="sig-policy-violation" data-policy-violation="revocation_required">${copy.revocationPolicyUnmet}</div>`
          : nothing
      }
      <div class="sig-item-meta">
        <span>${messages.coversWholeDoc}: ${sig.coversWholeDocument ? messages.sigYes : messages.sigNo}</span>
        <span>${messages.sigBytes}: ${byteLen}</span>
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
        ${sig.timestampError ? html`<span data-tsa-error=${sig.timestampError}>${sig.timestampError}</span>` : nothing}
        ${sig.ltvEnabled ? html`<span data-ltv="enabled">LTV</span>` : nothing}
      </div>
      ${
        sig.certificate
          ? html`
              <div class="sig-cert" data-cert-subject=${sig.certificate.subjectCn ?? ""}>
                ${certVerified ? messages.sigSigner : messages.sigUnverifiedSigner}:
                ${sig.certificate.subjectCn ?? messages.sigUnknown} · ${messages.sigIssuer}:
                ${sig.certificate.issuerCn ?? messages.sigUnknown}
              </div>
            `
          : nothing
      }
      ${
        sig.digestSha256
          ? html`<div class="sig-digest"><span>${messages.signedDigest}:</span><code>${sig.digestSha256}</code></div>`
          : nothing
      }
    </div>
  `;
}

export function renderSignaturePopover(
  report: PdfSignatureReport | null,
  open: boolean,
  messages: VellumUiMessages,
  onClose: () => void,
  locale?: VellumLocale,
): TemplateResult | typeof nothing {
  const view = report as SignatureReportView | null;
  if (!open || !view || (!view.hasSignatures && !isReportFailed(view))) {
    return nothing;
  }
  const copy = getFailureCopy(messages, locale);
  const failed = isReportFailed(view);
  return html`
    <div
      class="side-panel sig-panel ${failed ? "sig-panel-failed" : ""}"
      role="region"
      data-sig-state=${failed ? "verification_failed" : "populated"}
      aria-label=${messages.signatureDetails}
    >
      <div class="sig-panel-header">
        <strong>${failed ? copy.verificationFailed : `${messages.signatureDetails} (${view.signatures.length})`}</strong>
        <button data-action="close-signature-panel" @click=${onClose}>${messages.close}</button>
      </div>
      ${
        failed
          ? html`
              <div class="sig-failure-banner" role="alert" data-sig-error="true">
                <strong>${copy.verificationFailed}</strong>
                <p>${copy.verificationFailedDetail}</p>
                ${view.verificationError ? html`<code class="sig-failure-detail">${view.verificationError}</code>` : nothing}
              </div>
            `
          : nothing
      }
      ${renderPolicySummary(view.appliedPolicy, copy)}
      <div class="sig-panel-list">
        ${view.signatures.map((sig) => renderSignatureItem(sig, messages, copy, view.appliedPolicy))}
      </div>
    </div>
  `;
}

/** Standalone Shadow DOM component rendering signature badge, empty state, and error-isolated popover. */
@customElement("vellum-signature-status")
export class VellumSignatureStatusElement extends LitElement {
  static styles = [signatureStatusStyles, touchTargetStyles];

  @property({ attribute: false }) report: SignatureReportView | null = null;
  @property({ type: String }) locale: VellumLocale = "en";
  @property({ type: Boolean }) open = true;
  @property({ attribute: false }) messages?: VellumUiMessages;

  render() {
    const msgs = this.messages ?? getMessages(this.locale).ui;
    const copy = getFailureCopy(msgs, this.locale);
    if (!this.report || (!this.report.hasSignatures && !isReportFailed(this.report))) {
      return html`<span class="sig-empty" data-sig-state="empty">${copy.noSignatures}</span>`;
    }
    return html`
      ${renderSignatureBadge(
        this.report,
        this.open,
        msgs,
        () => {
          this.open = !this.open;
        },
        this.locale,
      )}
      ${renderSignaturePopover(
        this.report,
        this.open,
        msgs,
        () => {
          this.open = false;
        },
        this.locale,
      )}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "vellum-signature-status": VellumSignatureStatusElement;
  }
}

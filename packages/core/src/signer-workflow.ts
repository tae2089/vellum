import { VellumError } from "./errors.js";
import type { NormalizedRect } from "./types.js";

export interface SignerRole {
  id: string;
  name: string;
  email?: string;
  /** 1-based signing order when sequential mode is enabled. */
  order: number;
  color?: string;
}

export type SignatureFieldType = "signature" | "initial" | "date";

export interface SignerField {
  id: string;
  signerId: string;
  type: SignatureFieldType;
  pageIndex: number;
  rect: NormalizedRect;
  required: boolean;
  label?: string;
  value?: string;
  signedAt?: string;
  pkcs7Hex?: string;
}

export interface Pkcs7SignRequest {
  signer: SignerRole;
  field: SignerField;
  payload: Uint8Array;
  signedAt: string;
}

export interface Pkcs7SignResult {
  pkcs7Hex: string;
  certificateCn?: string;
  algorithm?: string;
}

/**
 * Pluggable PKCS#7 / CMS signing hook (e.g. WebCrypto, smartcard/USB token, or remote KMS).
 */
export type Pkcs7SignerHook = (request: Pkcs7SignRequest) => Promise<Pkcs7SignResult>;

export interface CompleteFieldOptions {
  documentBytes?: Uint8Array;
  pkcs7Hook?: Pkcs7SignerHook;
  signedAt?: string;
}

export interface SignerWorkflowSnapshot {
  sequential: boolean;
  activeSignerId: string | null;
  signers: SignerRole[];
  fields: SignerField[];
  completedCount: number;
  requiredCount: number;
  isComplete: boolean;
}

export type SignerWorkflowListener = (snapshot: SignerWorkflowSnapshot) => void;

export class SignerWorkflowController {
  private readonly sequential: boolean;
  private readonly signers: SignerRole[];
  private readonly fields: SignerField[] = [];
  private readonly listeners = new Set<SignerWorkflowListener>();
  private readonly skippedOptionalSigners = new Set<string>();
  private readonly inFlightFieldIds = new Set<string>();

  constructor(signers: SignerRole[], options: { sequential?: boolean } = {}) {
    this.sequential = options.sequential !== false;
    this.signers = [...signers].sort((a, b) => a.order - b.order);
  }

  assignField(field: SignerField): void {
    const signerExists = this.signers.some((s) => s.id === field.signerId);
    if (!signerExists) {
      throw new VellumError(
        "ANNOTATION_FAILED",
        `Cannot assign field "${field.id}" to unknown signer "${field.signerId}".`,
      );
    }
    this.skippedOptionalSigners.delete(field.signerId);
    const existingIdx = this.fields.findIndex((f) => f.id === field.id);
    if (existingIdx >= 0) {
      this.fields[existingIdx] = { ...field };
    } else {
      this.fields.push({ ...field });
    }
    this.emit();
  }

  removeField(fieldId: string): boolean {
    const idx = this.fields.findIndex((f) => f.id === fieldId);
    if (idx === -1) {
      return false;
    }
    this.fields.splice(idx, 1);
    this.emit();
    return true;
  }

  getFieldsForSigner(signerId: string): SignerField[] {
    return this.fields.filter((f) => f.signerId === signerId).map((f) => ({ ...f }));
  }

  skipOptionalFields(signerId: string): void {
    if (!this.signers.some((s) => s.id === signerId)) {
      throw new VellumError("ANNOTATION_FAILED", `Unknown signer "${signerId}".`);
    }
    const hasUnsignedRequired = this.fields.some(
      (f) => f.signerId === signerId && f.required && !f.signedAt,
    );
    if (hasUnsignedRequired) {
      throw new VellumError(
        "ANNOTATION_FAILED",
        `Signer "${signerId}" still has unsigned required fields.`,
      );
    }
    this.skippedOptionalSigners.add(signerId);
    this.emit();
  }

  isSignerCompleted(signerId: string): boolean {
    const signerFields = this.fields.filter((f) => f.signerId === signerId);
    if (signerFields.length === 0) {
      return true;
    }
    const required = signerFields.filter((f) => f.required);
    if (!required.every((f) => Boolean(f.signedAt))) {
      return false;
    }
    const optional = signerFields.filter((f) => !f.required);
    if (optional.length === 0 || this.skippedOptionalSigners.has(signerId)) {
      return true;
    }
    return optional.every((f) => Boolean(f.signedAt));
  }

  getActiveSigner(): SignerRole | null {
    for (const signer of this.signers) {
      if (!this.isSignerCompleted(signer.id)) {
        return { ...signer };
      }
    }
    return null;
  }

  canSignerAct(signerId: string): boolean {
    if (!this.signers.some((s) => s.id === signerId)) {
      return false;
    }
    if (!this.sequential) {
      return true;
    }
    const active = this.getActiveSigner();
    return active !== null && active.id === signerId;
  }

  async completeField(
    fieldId: string,
    value: string,
    options: CompleteFieldOptions = {},
  ): Promise<SignerField> {
    const target = this.fields.find((f) => f.id === fieldId);
    if (!target) {
      throw new VellumError("ANNOTATION_FAILED", `Signature field "${fieldId}" not found.`);
    }
    if (this.inFlightFieldIds.has(fieldId)) {
      throw new VellumError(
        "ANNOTATION_FAILED",
        `Signature field "${fieldId}" is already being signed.`,
      );
    }
    if (!this.canSignerAct(target.signerId)) {
      const reason = this.isSignerCompleted(target.signerId)
        ? `Signer "${target.signerId}" has already completed their turn.`
        : `Signer "${target.signerId}" cannot sign yet; waiting for earlier signer in sequence.`;
      throw new VellumError("ANNOTATION_FAILED", reason);
    }
    const signer = this.signers.find((s) => s.id === target.signerId);
    if (!signer) {
      throw new VellumError("ANNOTATION_FAILED", `Signer "${target.signerId}" not found.`);
    }

    const signedAt = options.signedAt ?? new Date().toISOString();
    let pkcs7Hex: string | undefined;
    if (options.pkcs7Hook) {
      if (!options.documentBytes || options.documentBytes.byteLength === 0) {
        throw new VellumError(
          "ANNOTATION_FAILED",
          "Document bytes are required for PKCS#7 signing.",
        );
      }
      this.inFlightFieldIds.add(fieldId);
      try {
        const result = await options.pkcs7Hook({
          signer: { ...signer },
          field: { ...target },
          payload: options.documentBytes,
          signedAt,
        });
        pkcs7Hex = result.pkcs7Hex;
      } finally {
        this.inFlightFieldIds.delete(fieldId);
      }
    }

    // Guard against concurrent removeField() or assignField() replacement during async signing (#235).
    const currentIdx = this.fields.indexOf(target);
    if (currentIdx === -1) {
      throw new VellumError(
        "ANNOTATION_FAILED",
        `Signature field "${fieldId}" was removed or replaced during signing.`,
      );
    }

    target.value = value;
    target.signedAt = signedAt;
    target.pkcs7Hex = pkcs7Hex;
    this.emit();
    return { ...target };
  }

  getSnapshot(): SignerWorkflowSnapshot {
    const required = this.fields.filter((f) => f.required);
    const tracked = required.length > 0 ? required : this.fields;
    const completedCount = tracked.filter((f) => Boolean(f.signedAt)).length;
    const active = this.getActiveSigner();
    return {
      sequential: this.sequential,
      activeSignerId: active?.id ?? null,
      signers: this.signers.map((s) => ({ ...s })),
      fields: this.fields.map((f) => ({ ...f })),
      completedCount,
      requiredCount: tracked.length,
      isComplete: this.fields.length > 0 && this.signers.every((s) => this.isSignerCompleted(s.id)),
    };
  }

  subscribe(listener: SignerWorkflowListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }
}

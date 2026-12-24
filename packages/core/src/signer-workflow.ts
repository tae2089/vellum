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

  isSignerCompleted(signerId: string): boolean {
    const required = this.fields.filter((f) => f.signerId === signerId && f.required);
    if (required.length === 0) {
      return true;
    }
    return required.every((f) => Boolean(f.signedAt));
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
    if (!this.canSignerAct(target.signerId)) {
      throw new VellumError(
        "ANNOTATION_FAILED",
        `Signer "${target.signerId}" cannot sign yet; waiting for earlier signer in sequence.`,
      );
    }
    const signer = this.signers.find((s) => s.id === target.signerId);
    if (!signer) {
      throw new VellumError("ANNOTATION_FAILED", `Signer "${target.signerId}" not found.`);
    }

    const signedAt = options.signedAt ?? new Date().toISOString();
    let pkcs7Hex: string | undefined;
    if (options.pkcs7Hook) {
      const payload =
        options.documentBytes ?? new TextEncoder().encode(`${fieldId}:${value}:${signedAt}`);
      const result = await options.pkcs7Hook({
        signer: { ...signer },
        field: { ...target },
        payload,
        signedAt,
      });
      pkcs7Hex = result.pkcs7Hex;
    }

    target.value = value;
    target.signedAt = signedAt;
    target.pkcs7Hex = pkcs7Hex;
    this.emit();
    return { ...target };
  }

  getSnapshot(): SignerWorkflowSnapshot {
    const required = this.fields.filter((f) => f.required);
    const completedCount = required.filter((f) => Boolean(f.signedAt)).length;
    const active = this.getActiveSigner();
    return {
      sequential: this.sequential,
      activeSignerId: active?.id ?? null,
      signers: this.signers.map((s) => ({ ...s })),
      fields: this.fields.map((f) => ({ ...f })),
      completedCount,
      requiredCount: required.length,
      isComplete: required.length > 0 && completedCount === required.length,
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

import {
  hasPdfByteToken,
  isPdfEncryptedOrUnknown,
  type ParsedIndirectObject,
} from "./pdf-object-parser.js";
import { hasObjStmToken, parseAllPdfObjects } from "./pdf-objstm.js";

export function indexPdfObjects(bytes: Uint8Array): Map<number, ParsedIndirectObject> {
  const map = new Map<number, ParsedIndirectObject>();
  for (const obj of parseAllPdfObjects(bytes)) {
    map.set(obj.objectNumber, obj);
  }
  return map;
}

/** Shared only within a single metadata read. The caller can reuse and edit its bytes. */
export class PdfToolObjects {
  private encrypted?: boolean;
  private hasObjectStreams?: boolean;
  private objects?: ReadonlyMap<number, ParsedIndirectObject>;

  constructor(readonly bytes: Uint8Array) {}

  forToken(token: "/OCGs" | "/EF"): ReadonlyMap<number, ParsedIndirectObject> | undefined {
    this.encrypted ??= isPdfEncryptedOrUnknown(this.bytes);
    if (this.encrypted) return;
    // Both layer properties and file specifications may be compressed (#887).
    if (!hasPdfByteToken(this.bytes, token)) {
      this.hasObjectStreams ??= hasObjStmToken(this.bytes);
      if (!this.hasObjectStreams) return;
    }
    this.objects ??= indexPdfObjects(this.bytes);
    return this.objects;
  }
}

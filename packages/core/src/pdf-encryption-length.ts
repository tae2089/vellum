import { VellumError } from "./errors.js";
import { rewritePdfEntries } from "./pdf-name-entries.js";
import { skipSpaceOrComments } from "./pdf-object-bounds.js";
import { type ParsedIndirectObject, splitObjectStream } from "./pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "./pdf-raw-latin1.js";
import { streamLengthField } from "./pdf-stream-length.js";

export type StreamLengthSpec =
  | { kind: "direct"; value: number }
  | { kind: "indirect"; objectNumber: number; generationNumber: number };

export interface EncryptedStreamRecord {
  objectNumber: number;
  expectedLength: number;
}

export interface IndirectLengthUpdate {
  objectNumber: number;
  generationNumber: number;
  value: number;
}

function failClosed(message: string): never {
  throw new VellumError("PAGE_OPERATION_FAILED", message);
}

/** Parses a PDF object body strictly as a single non-negative integer (comments/whitespace allowed). */
export function parseStrictNonNegativeInt(bytes: Uint8Array): number | null {
  const start = skipSpaceOrComments(bytes, 0);
  const window = decodeRawLatin1(bytes.subarray(start, start + 12));
  const match = /^\+?(\d{1,10})/.exec(window);
  if (!match?.[1]) return null;
  const end = start + match[0].length;
  if (skipSpaceOrComments(bytes, end) !== bytes.length) return null;
  const value = Number(match[1]);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** Parses the single outer top-level `/Length` entry from a PDF stream dictionary. */
export function parseStreamLengthSpec(dictText: string): StreamLengthSpec {
  const field = streamLengthField(dictText);
  if (!field) {
    failClosed("Missing or ambiguous /Length entry in PDF stream dictionary.");
  }
  if (/^\+?\d{1,10}$/.test(field)) {
    const value = Number(field);
    if (!Number.isSafeInteger(value) || value < 0) {
      failClosed("Invalid direct /Length integer in PDF stream dictionary.");
    }
    return { kind: "direct", value };
  }
  const ref = /^(\d{1,10})\s+(\d{1,5})\s+R$/.exec(field);
  if (ref?.[1] && ref[2]) {
    return {
      kind: "indirect",
      objectNumber: Number(ref[1]),
      generationNumber: Number(ref[2]),
    };
  }
  failClosed("Unsupported or non-integer /Length entry in PDF stream dictionary.");
}

/** Replaces ONLY the single outer top-level direct `/Length` entry with `newLength`. */
export function replaceDirectStreamLength(dictText: string, newLength: number): string {
  let replaced = 0;
  const updated = rewritePdfEntries(dictText, ({ depth, key }) => {
    if (depth === 1 && key === "Length") {
      replaced++;
      return `/Length ${newLength}`;
    }
    return undefined;
  });
  if (replaced !== 1) {
    failClosed("Failed to update direct /Length entry in PDF stream dictionary.");
  }
  return updated;
}

/** Resolves and validates an indirect `/Length N G R` target object strictly. */
export function resolveIndirectLengthObject(
  objectNumber: number,
  generationNumber: number,
  objectsById: ReadonlyMap<number, ParsedIndirectObject>,
): { object: ParsedIndirectObject; value: number } {
  const target = objectsById.get(objectNumber);
  if (!target) {
    failClosed(`Indirect /Length object ${objectNumber} ${generationNumber} R not found.`);
  }
  if (target.generationNumber !== generationNumber) {
    failClosed(
      `Indirect /Length object ${objectNumber} generation mismatch (expected ${generationNumber}, found ${target.generationNumber}).`,
    );
  }
  const value = parseStrictNonNegativeInt(target.bodyBytes);
  if (value === null) {
    failClosed(
      `Indirect /Length object ${objectNumber} ${generationNumber} R is not a valid non-negative integer.`,
    );
  }
  return { object: target, value };
}

/** Applies all queued indirect `/Length` updates to serialized object entries. */
export function applyIndirectLengthUpdates(
  encodedObjects: ParsedIndirectObject[],
  updates: ReadonlyMap<number, IndirectLengthUpdate>,
): void {
  if (updates.size === 0) return;
  const indexById = new Map<number, number>();
  for (let i = 0; i < encodedObjects.length; i++) {
    const entry = encodedObjects[i];
    if (entry) indexById.set(entry.objectNumber, i);
  }
  for (const update of updates.values()) {
    const idx = indexById.get(update.objectNumber);
    const existing = idx !== undefined ? encodedObjects[idx] : undefined;
    if (!existing || existing.generationNumber !== update.generationNumber) {
      failClosed(
        `Cannot update indirect /Length object ${update.objectNumber} ${update.generationNumber} R before saving.`,
      );
    }
    encodedObjects[idx as number] = {
      objectNumber: existing.objectNumber,
      generationNumber: existing.generationNumber,
      bodyBytes: encodeRawLatin1(`\n${update.value}\n`),
    };
  }
}

/**
 * Verifies every encrypted stream object's recorded `/Length` (direct or indirect)
 * matches the actual encrypted byte length before returning the saved PDF.
 */
export function verifyEncryptedStreamLengths(
  encodedObjects: readonly ParsedIndirectObject[],
  streams: readonly EncryptedStreamRecord[],
): void {
  if (streams.length === 0) return;
  const byId = new Map<number, ParsedIndirectObject>();
  for (const obj of encodedObjects) {
    byId.set(obj.objectNumber, obj);
  }
  for (const stream of streams) {
    const obj = byId.get(stream.objectNumber);
    if (!obj) {
      failClosed(`Encrypted stream object ${stream.objectNumber} missing during verification.`);
    }
    const split = splitObjectStream(obj.bodyBytes, stream.expectedLength);
    if (!split || split.dataEnd - split.dataStart !== stream.expectedLength) {
      failClosed(
        `Encrypted stream object ${stream.objectNumber} byte length mismatch during verification.`,
      );
    }
    const dictText = decodeRawLatin1(obj.bodyBytes.subarray(0, split.dictEnd));
    const spec = parseStreamLengthSpec(dictText);
    if (spec.kind === "direct") {
      if (spec.value !== stream.expectedLength) {
        failClosed(
          `Direct /Length mismatch on encrypted stream object ${stream.objectNumber} (recorded ${spec.value}, actual ${stream.expectedLength}).`,
        );
      }
      continue;
    }
    const { value } = resolveIndirectLengthObject(spec.objectNumber, spec.generationNumber, byId);
    if (value !== stream.expectedLength) {
      failClosed(
        `Indirect /Length mismatch on encrypted stream object ${stream.objectNumber} (recorded ${value}, actual ${stream.expectedLength}).`,
      );
    }
  }
}

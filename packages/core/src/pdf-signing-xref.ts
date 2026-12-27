import { VellumError } from "./errors.js";
import { attachmentFields } from "./pdf-attachment-values.js";
import { findDictionaryEnd, skipSpaceOrComments } from "./pdf-object-bounds.js";
import { stripPdfComments } from "./pdf-page-tree-parse.js";
import { decodeLatin1Fast, decodeTrailerTail } from "./pdf-raw-latin1.js";

export interface ClassicXrefEntry {
  inUse: boolean;
  offset: number;
  gen: number;
}

export interface ClassicXrefState {
  entries: Map<number, ClassicXrefEntry>;
  rootRef: string | undefined;
}

function parseTrailerSection(
  bytes: Uint8Array,
  pos: number,
): { prev?: number; rootRef?: string; ambiguous: boolean } {
  const start = skipSpaceOrComments(bytes, pos);
  const window = bytes.subarray(start, Math.min(bytes.length, start + 65_536));
  const end = findDictionaryEnd(window, 0);
  if (end < 0) {
    throw new VellumError("PAGE_OPERATION_FAILED", "Incomplete PDF trailer dictionary.");
  }
  const dict = stripPdfComments(decodeLatin1Fast(window.subarray(0, end))).trim();
  const fields = attachmentFields(dict);
  const rootCount = (dict.match(/\/Root\b/g) ?? []).length;
  const prevRaw = fields.get("Prev");
  let prev: number | undefined;
  if (prevRaw !== undefined) {
    if (!/^\d{1,10}$/.test(prevRaw.trim())) {
      throw new VellumError("PAGE_OPERATION_FAILED", "Invalid /Prev cross-reference offset.");
    }
    prev = Number(prevRaw.trim());
  }
  return { prev, rootRef: fields.get("Root"), ambiguous: rootCount > 1 };
}

function parseDecimalToken(token: string | undefined): number | undefined {
  return token && /^\d{1,10}$/.test(token) ? Number(token) : undefined;
}

function readXrefSubsection(
  id: number,
  count: number,
  nextToken: () => string | undefined,
  entries: Map<number, ClassicXrefEntry>,
): void {
  for (let i = 0; i < count; i++) {
    const locTok = nextToken();
    const genTok = nextToken();
    const flag = nextToken();
    if (!locTok || !genTok || (flag !== "n" && flag !== "f")) {
      throw new VellumError("PAGE_OPERATION_FAILED", "Malformed classic PDF xref entry.");
    }
    const objNum = id + i;
    if (objNum > 0 && !entries.has(objNum)) {
      entries.set(objNum, { inUse: flag === "n", offset: Number(locTok), gen: Number(genTok) });
    }
  }
}

function readClassicSectionAt(
  bytes: Uint8Array,
  offset: number,
  entries: Map<number, ClassicXrefEntry>,
): { prev?: number; rootRef?: string; ambiguous: boolean } {
  let pos = offset + 4;
  const nextToken = (): string | undefined => {
    const start = skipSpaceOrComments(bytes, pos);
    const word = /^[a-z0-9]{1,10}/.exec(decodeLatin1Fast(bytes.subarray(start, start + 11)))?.[0];
    pos = start + (word?.length ?? 0);
    return word;
  };
  while (pos < bytes.length) {
    const first = nextToken();
    if (first === "trailer") return parseTrailerSection(bytes, pos);
    const id = parseDecimalToken(first);
    const count = parseDecimalToken(nextToken());
    if (id === undefined || count === undefined) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        "Malformed classic PDF cross-reference table.",
      );
    }
    readXrefSubsection(id, count, nextToken, entries);
  }
  throw new VellumError("PAGE_OPERATION_FAILED", "Missing trailer after classic PDF xref table.");
}

function readStartXrefOffset(bytes: Uint8Array): number {
  const tail = decodeTrailerTail(bytes);
  const startIdx = tail.lastIndexOf("startxref");
  if (startIdx < 0) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot determine current PDF state: missing startxref.",
    );
  }
  const offsetStr = /^startxref\s+(\d{1,10})\b/.exec(tail.slice(startIdx))?.[1];
  const pos = offsetStr ? Number(offsetStr) : Number.NaN;
  if (!Number.isSafeInteger(pos) || pos < 0 || pos >= bytes.length) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot determine current PDF state: invalid or out-of-bounds startxref offset.",
    );
  }
  return pos;
}

/** Walks the classic xref/trailer chain backwards from `startxref` when it points to `xref`. */
export function resolveClassicXrefIfStrict(
  bytes: Uint8Array,
  stopAtLegacyPrevOffset?: number,
): ClassicXrefState | null {
  let pos = readStartXrefOffset(bytes);
  if (decodeLatin1Fast(bytes.subarray(pos, pos + 4)) !== "xref") return null;

  const entries = new Map<number, ClassicXrefEntry>();
  const visited = new Set<number>();
  let rootRef: string | undefined;
  while (pos !== 0 && pos !== stopAtLegacyPrevOffset) {
    if (pos < 0 || pos >= bytes.length || visited.has(pos)) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        "Cannot determine current PDF state: invalid or cyclic /Prev xref chain.",
      );
    }
    visited.add(pos);
    if (decodeLatin1Fast(bytes.subarray(pos, pos + 4)) !== "xref") {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        "Cannot determine current PDF state: /Prev does not point to a valid xref table.",
      );
    }
    const sec = readClassicSectionAt(bytes, pos, entries);
    if (sec.ambiguous) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        "Cannot determine current PDF state: duplicate /Root in trailer.",
      );
    }
    if (sec.rootRef !== undefined && rootRef === undefined) rootRef = sec.rootRef;
    pos = sec.prev ?? 0;
  }
  return { entries, rootRef };
}

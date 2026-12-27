import { VellumError } from "./errors.js";
import { attachmentFields } from "./pdf-attachment-values.js";
import { readActiveSource, readClassicSource, readIncrementalSource } from "./pdf-classic-xref.js";
import { bytesToHex } from "./pdf-crypto.js";
import { editDictionary } from "./pdf-edit-array.js";
import {
  hasTrailerEncryptBytes,
  type ParsedIndirectObject,
  parseIndirectObjects,
  splitObjectStream,
} from "./pdf-object-parser.js";
import { stripPdfComments } from "./pdf-page-tree-parse.js";
import { decodeRawLatin1 } from "./pdf-raw-latin1.js";
import { pdfReferenceStrings } from "./pdf-reference-scan.js";
import { sha256Bytes } from "./pdf-sha.js";
import { type ClassicXrefState, resolveClassicXrefIfStrict } from "./pdf-signing-xref.js";
import { PdfTraversal, resolveKidsArrayBody } from "./pdf-traversal.js";

const INDIRECT_REF_RE = /^(\d{1,10})\s+(\d{1,5})\s+R$/;

export interface PdfDocumentStatePage {
  objNum: number;
  generationNumber: number;
  contentHashHex: string;
  boxSignature: string;
}

export interface PdfDocumentState {
  source: ReturnType<typeof readIncrementalSource>;
  objMap: Map<number, string>;
  rootObjNum: number;
  rootGenNum: number;
  pageCount: number;
  pages: PdfDocumentStatePage[];
  strictXref: boolean;
}

export function buildObjectDictMap(objects: readonly ParsedIndirectObject[]): Map<number, string> {
  const objMap = new Map<number, string>();
  for (const obj of objects) {
    const sp = splitObjectStream(obj.bodyBytes);
    objMap.set(
      obj.objectNumber,
      decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes),
    );
  }
  return objMap;
}

function parseIndirectRef(raw: string | undefined): { objNum: number; gen: number } | null {
  if (!raw) return null;
  const match = INDIRECT_REF_RE.exec(raw.trim());
  if (!match) return null;
  return { objNum: Number(match[1]), gen: Number(match[2]) };
}

function resolveActiveContentObject(
  refStr: string,
  byNum: ReadonlyMap<number, ParsedIndirectObject>,
  xref: ClassicXrefState | null,
): ParsedIndirectObject {
  const ref = parseIndirectRef(refStr);
  const target = ref ? byNum.get(ref.objNum) : undefined;
  if (!ref || !target || target.generationNumber !== ref.gen) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Cannot resolve page content stream reference "${refStr}".`,
    );
  }
  const entry = xref?.entries.get(ref.objNum);
  if (entry && !entry.inUse) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Page content stream object ${ref.objNum} is marked free in active xref.`,
    );
  }
  return target;
}

function hashContentRefList(
  refStrings: readonly string[],
  byNum: ReadonlyMap<number, ParsedIndirectObject>,
  xref: ClassicXrefState | null,
): string {
  const parts = refStrings.map(
    (refStr) => resolveActiveContentObject(refStr, byNum, xref).bodyBytes,
  );
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const combined = new Uint8Array(total);
  let cursor = 0;
  for (const part of parts) {
    combined.set(part, cursor);
    cursor += part.byteLength;
  }
  return bytesToHex(sha256Bytes(combined));
}

function hashPageContents(
  pageDict: string,
  byNum: ReadonlyMap<number, ParsedIndirectObject>,
  objMap: ReadonlyMap<number, string>,
  xref: ClassicXrefState | null,
): string {
  const contentsVal = attachmentFields(pageDict).get("Contents");
  if (!contentsVal || contentsVal === "null") return bytesToHex(sha256Bytes(new Uint8Array(0)));
  const trimmed = contentsVal.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    return hashContentRefList(pdfReferenceStrings(trimmed.slice(1, -1)), byNum, xref);
  }
  const indirect = parseIndirectRef(trimmed);
  if (!indirect) {
    throw new VellumError("PAGE_OPERATION_FAILED", "Unsupported page /Contents entry.");
  }
  const target = resolveActiveContentObject(trimmed, byNum, xref);
  const raw = stripPdfComments(objMap.get(indirect.objNum) ?? "").trim();
  if (raw.startsWith("[") && raw.endsWith("]")) {
    return hashContentRefList(pdfReferenceStrings(raw.slice(1, -1)), byNum, xref);
  }
  return bytesToHex(sha256Bytes(target.bodyBytes));
}

function readInheritedBox(dict: string, key: "MediaBox" | "CropBox" | "Rotate"): string | null {
  const value = attachmentFields(dict).get(key);
  return value ? value.replace(/\s+/g, " ").trim() : null;
}

function assertObjectActive(
  objNum: number,
  gen: number,
  byNum: ReadonlyMap<number, ParsedIndirectObject>,
  xref: ClassicXrefState | null,
  label: string,
): ParsedIndirectObject {
  const obj = byNum.get(objNum);
  if (!obj || obj.generationNumber !== gen) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Cannot determine current PDF state: missing ${label} (${objNum} ${gen} R).`,
    );
  }
  const entry = xref?.entries.get(objNum);
  if (entry && (!entry.inUse || entry.gen !== gen)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Cannot determine current PDF state: ${label} (${objNum} ${gen} R) is not active in xref.`,
    );
  }
  return obj;
}

interface WalkContext {
  byNum: ReadonlyMap<number, ParsedIndirectObject>;
  objMap: ReadonlyMap<number, string>;
  xref: ClassicXrefState | null;
  visited: PdfTraversal;
  pages: PdfDocumentStatePage[];
}

function walkStrictPageTree(
  objNum: number,
  gen: number,
  depth: number,
  inherited: { mediaBox: string; cropBox: string; rotate: string },
  ctx: WalkContext,
): void {
  if (!ctx.visited.enter(objNum, depth)) {
    throw new VellumError("PAGE_OPERATION_FAILED", "Cyclic or overly deep PDF page tree.");
  }
  const obj = assertObjectActive(objNum, gen, ctx.byNum, ctx.xref, "page tree node");
  const dict = editDictionary(ctx.objMap.get(objNum) ?? "");
  const fields = attachmentFields(dict);
  const type = fields.get("Type");
  const next = {
    mediaBox: readInheritedBox(dict, "MediaBox") ?? inherited.mediaBox,
    cropBox: readInheritedBox(dict, "CropBox") ?? inherited.cropBox,
    rotate: readInheritedBox(dict, "Rotate") ?? inherited.rotate,
  };
  if (type === "/Pages") {
    const kids = resolveKidsArrayBody(dict, ctx.objMap);
    if (kids === null) {
      throw new VellumError("PAGE_OPERATION_FAILED", "Unresolvable /Kids array in PDF page tree.");
    }
    for (const refStr of pdfReferenceStrings(kids)) {
      const ref = parseIndirectRef(refStr);
      if (!ref) throw new VellumError("PAGE_OPERATION_FAILED", "Invalid /Kids reference.");
      walkStrictPageTree(ref.objNum, ref.gen, depth + 1, next, ctx);
    }
    return;
  }
  if (type === "/Page") {
    const contentHashHex = hashPageContents(dict, ctx.byNum, ctx.objMap, ctx.xref);
    ctx.pages.push({
      objNum: obj.objectNumber,
      generationNumber: obj.generationNumber,
      contentHashHex,
      boxSignature: `${next.mediaBox}|${next.cropBox}|${next.rotate}`,
    });
    return;
  }
  throw new VellumError(
    "PAGE_OPERATION_FAILED",
    `Unexpected page tree node /Type ${type ?? "(missing)"} at object ${objNum}.`,
  );
}

function buildActiveObjectIndex(
  objects: readonly ParsedIndirectObject[],
  xref: ClassicXrefState | null,
  byOffset: ReadonlyMap<number, ParsedIndirectObject>,
) {
  const byNum = new Map<number, ParsedIndirectObject>();
  for (const obj of objects) byNum.set(obj.objectNumber, obj);
  if (!xref) return { byNum, objMap: buildObjectDictMap([...byNum.values()]) };
  for (const [objNum, entry] of xref.entries) {
    if (!entry.inUse) continue;
    const atOffset = byOffset.get(entry.offset);
    if (atOffset?.objectNumber === objNum && atOffset.generationNumber === entry.gen) {
      byNum.set(objNum, atOffset);
    }
  }
  return { byNum, objMap: buildObjectDictMap([...byNum.values()]) };
}

function assertDeclaredPageCount(pagesDict: string, actualCount: number): void {
  const declaredCountRaw = attachmentFields(pagesDict).get("Count");
  if (declaredCountRaw === undefined) return;
  const declaredCount = Number(declaredCountRaw.trim());
  if (!Number.isInteger(declaredCount) || declaredCount !== actualCount) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Cannot determine current PDF state: /Count (${declaredCountRaw}) does not match resolved pages (${actualCount}).`,
    );
  }
}

/** Resolves and validates the exact active document state (catalog, page tree, page contents). */
export function capturePdfDocumentState(
  pdfBytes: Uint8Array,
  stopAtLegacyPrevOffset?: number,
): PdfDocumentState {
  if (pdfBytes.length < 8 || decodeRawLatin1(pdfBytes.subarray(0, 5)) !== "%PDF-") {
    throw new VellumError(
      "UNSUPPORTED_FORMAT",
      "Input bytes do not start with a valid %PDF- header.",
    );
  }
  if (hasTrailerEncryptBytes(pdfBytes)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot incrementally update an encrypted PDF; decrypt the document first.",
    );
  }
  const active = readActiveSource(pdfBytes);
  const source = readIncrementalSource(pdfBytes);
  let xref: ClassicXrefState | null = null;
  const byOffset = new Map<number, ParsedIndirectObject>();
  if (!active.compressed) {
    if (readClassicSource(pdfBytes).ambiguousStructure) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        "Cannot determine current PDF state: ambiguous PDF trailer or object boundaries.",
      );
    }
    xref = resolveClassicXrefIfStrict(pdfBytes, stopAtLegacyPrevOffset);
    if (xref) parseIndirectObjects(pdfBytes, undefined, byOffset);
  }
  const activeRootRef = parseIndirectRef(xref?.rootRef ?? source.fields.get("Root"));
  if (!activeRootRef) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot determine current PDF state: missing or invalid trailer /Root reference.",
    );
  }
  const { byNum, objMap } = buildActiveObjectIndex(source.objects, xref, byOffset);
  assertObjectActive(activeRootRef.objNum, activeRootRef.gen, byNum, xref, "catalog /Root");
  const catalogDict = editDictionary(objMap.get(activeRootRef.objNum) ?? "");
  const pagesRef = parseIndirectRef(attachmentFields(catalogDict).get("Pages"));
  if (!pagesRef) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot determine current PDF state: missing catalog /Pages reference.",
    );
  }
  assertObjectActive(pagesRef.objNum, pagesRef.gen, byNum, xref, "page tree /Pages");
  const pagesDict = editDictionary(objMap.get(pagesRef.objNum) ?? "");
  const pages: PdfDocumentStatePage[] = [];
  walkStrictPageTree(
    pagesRef.objNum,
    pagesRef.gen,
    1,
    { mediaBox: "", cropBox: "", rotate: "" },
    { byNum, objMap, xref, visited: new PdfTraversal(), pages },
  );
  assertDeclaredPageCount(pagesDict, pages.length);
  return {
    source,
    objMap,
    rootObjNum: activeRootRef.objNum,
    rootGenNum: activeRootRef.gen,
    pageCount: pages.length,
    pages,
    strictXref: active.compressed || xref !== null,
  };
}

/** Verifies an incremental update preserved the original byte prefix, page count, and page contents. */
export function assertDocumentStatePreserved(
  before: PdfDocumentState,
  after: PdfDocumentState,
  originalBytes: Uint8Array,
  savedBytes: Uint8Array,
  label: string,
): void {
  if (savedBytes.byteLength < originalBytes.byteLength) {
    throw new VellumError("PAGE_OPERATION_FAILED", `${label} truncated the original PDF bytes.`);
  }
  for (let i = 0; i < originalBytes.byteLength; i++) {
    if (savedBytes[i] !== originalBytes[i]) {
      throw new VellumError("PAGE_OPERATION_FAILED", `${label} modified original PDF bytes.`);
    }
  }
  if (after.pageCount !== before.pageCount) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `${label} altered PDF page count (${before.pageCount} -> ${after.pageCount}).`,
    );
  }
  for (let i = 0; i < before.pages.length; i++) {
    const prev = before.pages[i];
    const next = after.pages[i];
    if (
      !prev ||
      !next ||
      prev.objNum !== next.objNum ||
      prev.generationNumber !== next.generationNumber ||
      prev.contentHashHex !== next.contentHashHex ||
      prev.boxSignature !== next.boxSignature
    ) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `${label} altered page ${i + 1} contents or geometry.`,
      );
    }
  }
}

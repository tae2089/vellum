import { zlibInflateSync } from "../pdf-flate-inflate.js";
import { findBytesIndex, hasPdfByteToken } from "../pdf-object-parser.js";
import { parseAllPdfObjects } from "../pdf-objstm.js";
import { decodeRawLatin1 } from "../pdf-raw-latin1.js";
import { resolveOrderedPages } from "../searchable-pdf-writer.js";
import type { PageInfo } from "../types.js";
import { savePdfDocument } from "./pdfium-page-ops.js";
import type { PdfiumModule } from "./pdfium-types.js";

const encoder = new TextEncoder();
const USER_UNIT = encoder.encode("/UserUnit");
const OBJECT_STREAM = encoder.encode("/ObjStm");
const STREAM = encoder.encode("stream");
const END_STREAM = encoder.encode("endstream");
/** Object streams hold dictionaries only; a file is not searched past this much of them. */
const MAX_INFLATED_BYTES = 64 * 1024 * 1024;
/** A larger encrypted file is not copied just to look for `/UserUnit`. */
const MAX_UNPACK_BYTES = 16 * 1024 * 1024;

/** Documents with a `/UserUnit`; `units` is unset once their pages have been moved. */
const documents = new WeakMap<PdfiumModule, Map<number, { units?: number[] }>>();

function isAt(bytes: Uint8Array, at: number, token: Uint8Array): boolean {
  for (let i = 1; i < token.length; i++) if (bytes[at + i] !== token[i]) return false;
  return true;
}

/** The data of the stream whose dictionary holds the name at `at`. */
function streamAfter(bytes: Uint8Array, at: number): Uint8Array | null {
  const stream = findBytesIndex(bytes, STREAM, at);
  const end = findBytesIndex(bytes, END_STREAM, stream);
  if (stream < 0 || end < 0) return null;
  let start = stream + STREAM.length;
  if (bytes[start] === 0x0d) start++;
  if (bytes[start] === 0x0a) start++;
  return bytes.subarray(start, end);
}

/**
 * Whether the file or one of its object streams names `/UserUnit`. One pass over the names, and
 * nothing else is unpacked, so a document without it costs little more than that pass.
 */
export function mayHaveUserUnit(bytes: Uint8Array): boolean {
  let budget = MAX_INFLATED_BYTES;
  for (let at = bytes.indexOf(0x2f); at >= 0; at = bytes.indexOf(0x2f, at + 1)) {
    const next = bytes[at + 1];
    if (next === USER_UNIT[1] && isAt(bytes, at, USER_UNIT)) return true;
    if (next !== OBJECT_STREAM[1] || budget <= 0 || !isAt(bytes, at, OBJECT_STREAM)) continue;
    const data = streamAfter(bytes, at);
    const inflated = data && zlibInflateSync(data, budget);
    if (!inflated) continue;
    if (hasPdfByteToken(inflated, "/UserUnit")) return true;
    budget -= inflated.length;
  }
  return false;
}

const isEncryptedWithObjectStreams = (bytes: Uint8Array) =>
  bytes.length <= MAX_UNPACK_BYTES &&
  hasPdfByteToken(bytes, "/Encrypt") &&
  hasPdfByteToken(bytes, "/ObjStm");

/** `/UserUnit` of each page in order, object streams included. */
export function readUserUnits(bytes: Uint8Array): number[] {
  const objects = new Map<number, string>();
  for (const object of parseAllPdfObjects(bytes)) {
    objects.set(object.objectNumber, decodeRawLatin1(object.bodyBytes));
  }
  // The newest trailer or cross-reference stream is written last.
  const roots = [...decodeRawLatin1(bytes.subarray(-4096)).matchAll(/\/Root\s+(\d+)\s+\d+\s+R/g)];
  const root =
    roots.at(-1)?.[1] ??
    [...decodeRawLatin1(bytes).matchAll(/\/Root\s+(\d+)\s+\d+\s+R/g)].at(-1)?.[1];
  if (!root) return [];
  return resolveOrderedPages(Number(root), objects).map((page) => {
    const unit = Number(/\/UserUnit\s+([\d.]+)/.exec(page.dictBody)?.[1] ?? 1);
    return Number.isFinite(unit) && unit > 0 ? unit : 1;
  });
}

function unitsOrNone(read: () => number[]): number[] {
  try {
    return read();
  } catch {
    // The document still opens, with the sizes PDFium reports.
    return [];
  }
}

/**
 * Reads a document's `/UserUnit` values as it is loaded (#2468). PDFium ignores the entry and
 * offers no way to ask for it. A progressive load has no file bytes and is left alone.
 */
export function markUserUnits(
  pdfium: PdfiumModule,
  docHandle: number,
  bytes: Uint8Array | undefined,
): void {
  const handles = documents.get(pdfium) ?? new Map<number, { units?: number[] }>();
  documents.set(pdfium, handles);
  handles.delete(docHandle);
  if (!bytes) return;
  // The object streams of an encrypted file cannot be searched; PDFium unpacks them into
  // a copy when the pages are read (#3476).
  if (!mayHaveUserUnit(bytes)) {
    if (isEncryptedWithObjectStreams(bytes)) handles.set(docHandle, {});
    return;
  }
  const units = unitsOrNone(() => readUserUnits(bytes));
  if (units.some((unit) => unit !== 1)) handles.set(docHandle, { units });
}

/** Called when pages are deleted or moved, so the values are read again in their new order. */
export function forgetPageOrder(pdfium: PdfiumModule, docHandle: number): void {
  const entry = documents.get(pdfium)?.get(docHandle);
  if (entry) entry.units = undefined;
}

/** Adds `userUnit` to the pages that have one. Their sizes stay in the file's own units. */
export function addUserUnits(pdfium: PdfiumModule, docHandle: number, pages: PageInfo[]): void {
  const entry = documents.get(pdfium)?.get(docHandle);
  if (!entry) return;
  entry.units ??= unitsOrNone(() =>
    readUserUnits(new Uint8Array(savePdfDocument(pdfium, docHandle))),
  );
  for (const page of pages) {
    const unit = entry.units[page.pageIndex];
    if (unit !== undefined && unit !== 1) page.userUnit = unit;
  }
}

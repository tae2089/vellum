import { scanPdfDictEntries } from "./pdf-dict-strip.js";
import { parseIndirectObjects, splitObjectStream } from "./pdf-object-parser.js";
import { decodeRawLatin1 } from "./pdf-raw-latin1.js";

export interface PdfTrailerRefs {
  rootRef?: string;
  rootObjNum?: number;
  infoRef?: string;
  infoObjNum?: number;
  idRaw?: string;
  encryptRaw?: string;
  encrypted: boolean;
  startXref?: number;
}

function readDictEntry(dict: string, key: string): string | undefined {
  for (const e of scanPdfDictEntries(dict)) {
    if (e.decodedKey === key) return dict.slice(e.valueStart, e.valueEnd).trim();
  }
  return undefined;
}

function parseRefNum(raw: string | undefined): number | undefined {
  const m = raw ? /^(\d+)\s+\d+\s+R\b/.exec(raw.trim()) : null;
  return m?.[1] ? Number.parseInt(m[1], 10) : undefined;
}

function findLastStartXref(bytes: Uint8Array): number | undefined {
  const tailStart = Math.max(0, bytes.byteLength - 4096);
  const tail = decodeRawLatin1(bytes.subarray(tailStart));
  const matches = [...tail.matchAll(/\bstartxref\s+(\d+)/g)];
  const last = matches.at(-1)?.[1];
  if (!last) return undefined;
  const off = Number.parseInt(last, 10);
  return Number.isSafeInteger(off) && off >= 0 && off < bytes.byteLength ? off : undefined;
}

function skipLiteralString(text: string, start: number): number {
  let esc = false;
  let d = 1;
  let p = start + 1;
  for (; p < text.length && d > 0; p++) {
    if (esc) esc = false;
    else if (text[p] === "\\") esc = true;
    else if (text[p] === "(") d += 1;
    else if (text[p] === ")") d -= 1;
  }
  return p - 1;
}

function extractBalancedDict(text: string, start: number): string | undefined {
  let i = start;
  while (i < text.length && /\s/.test(text[i] ?? "")) i += 1;
  if (text[i] !== "<" || text[i + 1] !== "<") return undefined;
  let depth = 0;
  for (let p = i; p < text.length; p++) {
    const ch = text[p];
    if (ch === "(") {
      p = skipLiteralString(text, p);
    } else if (ch === "<" && text[p + 1] === "<") {
      depth += 1;
      p += 1;
    } else if (ch === ">" && text[p + 1] === ">") {
      depth -= 1;
      p += 1;
      if (depth === 0) return text.slice(i, p + 1);
    }
  }
  return undefined;
}

function readTrailerFromDict(dict: string, startXref: number | undefined): PdfTrailerRefs {
  const rootRef = readDictEntry(dict, "/Root");
  const infoRef = readDictEntry(dict, "/Info");
  const idRaw = readDictEntry(dict, "/ID");
  const encryptRaw = readDictEntry(dict, "/Encrypt");
  return {
    rootRef: rootRef && /^\d+\s+\d+\s+R$/.test(rootRef) ? rootRef : undefined,
    rootObjNum: parseRefNum(rootRef),
    infoRef: infoRef && /^\d+\s+\d+\s+R$/.test(infoRef) ? infoRef : undefined,
    infoObjNum: parseRefNum(infoRef),
    idRaw,
    encryptRaw: encryptRaw && encryptRaw !== "null" ? encryptRaw : undefined,
    encrypted: Boolean(encryptRaw && encryptRaw !== "null"),
    startXref,
  };
}

function resolveAtStartXref(pdfBytes: Uint8Array, startXref: number): PdfTrailerRefs | null {
  const slice = decodeRawLatin1(pdfBytes.subarray(startXref));
  if (slice.trimStart().startsWith("xref")) {
    const trIdx = slice.indexOf("trailer");
    const dict = trIdx >= 0 ? extractBalancedDict(slice, trIdx + 7) : undefined;
    return dict ? readTrailerFromDict(dict, startXref) : null;
  }
  const objMatch = /^\s*\d+\s+\d+\s+obj\b/.exec(slice);
  const dict = objMatch ? extractBalancedDict(slice, objMatch[0].length) : undefined;
  return dict && readDictEntry(dict, "/Type") === "/XRef"
    ? readTrailerFromDict(dict, startXref)
    : null;
}

function resolveLastXrefStream(
  pdfBytes: Uint8Array,
  startXref: number | undefined,
): PdfTrailerRefs | null {
  const objs = parseIndirectObjects(pdfBytes);
  for (let i = objs.length - 1; i >= 0; i--) {
    const obj = objs[i];
    if (!obj) continue;
    const sp = splitObjectStream(obj.bodyBytes);
    const dict = decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes);
    if (readDictEntry(dict, "/Type") === "/XRef") {
      return readTrailerFromDict(dict, startXref);
    }
  }
  return null;
}

/**
 * Resolves the latest PDF trailer dictionary by following `startxref` across classic
 * `trailer` dicts and PDF 1.5+ `/Type /XRef` stream objects (#4048).
 */
export function resolveLatestPdfTrailer(pdfBytes: Uint8Array): PdfTrailerRefs | null {
  if (pdfBytes.byteLength === 0) return null;
  const startXref = findLastStartXref(pdfBytes);
  if (startXref !== undefined) {
    const fromXref = resolveAtStartXref(pdfBytes, startXref);
    if (fromXref) return fromXref;
  }
  const tail = decodeRawLatin1(pdfBytes.subarray(Math.max(0, pdfBytes.byteLength - 65_536)));
  const lastTr = tail.lastIndexOf("trailer");
  const tailDict = lastTr >= 0 ? extractBalancedDict(tail, lastTr + 7) : undefined;
  return tailDict
    ? readTrailerFromDict(tailDict, startXref)
    : resolveLastXrefStream(pdfBytes, startXref);
}

function dictHasSignatureByteRange(dictText: string, parentKey: string, depth: number): boolean {
  if (depth > 16 || !dictText.trimStart().startsWith("<<")) return false;
  const entries = scanPdfDictEntries(dictText);
  const hasByteRange = entries.some((e) => e.decodedKey === "/ByteRange");
  const isSig =
    parentKey === "/Sig" ||
    entries.some(
      (e) =>
        (e.decodedKey === "/Type" && dictText.slice(e.valueStart, e.valueEnd).trim() === "/Sig") ||
        e.decodedKey === "/Contents" ||
        e.decodedKey === "/SubFilter",
    );
  if (hasByteRange && isSig) return true;
  for (const e of entries) {
    const val = dictText.slice(e.valueStart, e.valueEnd).trim();
    if (val.startsWith("<<") && dictHasSignatureByteRange(val, e.decodedKey, depth + 1)) {
      return true;
    }
  }
  return false;
}

/**
 * Checks structurally whether a PDF contains an active signature dictionary (`/ByteRange`)
 * inside indirect or nested dictionaries — ignoring comments, strings, and binary streams (#4048).
 */
export function pdfHasSignatureByteRange(pdfBytes: Uint8Array): boolean {
  for (const obj of parseIndirectObjects(pdfBytes)) {
    const sp = splitObjectStream(obj.bodyBytes);
    const dictText = decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes);
    if (dictHasSignatureByteRange(dictText, "", 0)) return true;
  }
  return false;
}

/**
 * Checks structurally whether a PDF catalog's `/AcroForm` dictionary specifies `/XFA` (#4048).
 */
export function pdfHasAcroFormXfa(pdfBytes: Uint8Array): boolean {
  const trailer = resolveLatestPdfTrailer(pdfBytes);
  const byNum = new Map<number, string>();
  for (const obj of parseIndirectObjects(pdfBytes)) {
    const sp = splitObjectStream(obj.bodyBytes);
    byNum.set(
      obj.objectNumber,
      decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes),
    );
  }
  const catalog = trailer?.rootObjNum ? byNum.get(trailer.rootObjNum) : undefined;
  if (!catalog) return false;
  const acroRaw = readDictEntry(catalog, "/AcroForm");
  if (!acroRaw) return false;
  const acroId = parseRefNum(acroRaw);
  const acroDict = acroId ? byNum.get(acroId) : acroRaw;
  if (!acroDict?.trimStart().startsWith("<<")) return false;
  return scanPdfDictEntries(acroDict).some((e) => e.decodedKey === "/XFA");
}

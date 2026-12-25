import { zlibInflateAsync } from "./pdf-flate.js";
import {
  hasPdfByteToken,
  hasTrailerEncryptBytes,
  type ParsedIndirectObject,
  splitObjectStream,
} from "./pdf-object-parser.js";
import { hasObjStmToken, parseAllPdfObjects } from "./pdf-objstm.js";
import { decodeRawLatin1 } from "./pdf-raw-latin1.js";

export const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;
export const MAX_TOTAL_ATTACHMENTS_BYTES = 150 * 1024 * 1024;

export interface PdfAttachment {
  id: string;
  fileName: string;
  mimeType: string;
  size: number;
  description: string;
  data: Uint8Array;
  compressed: boolean;
  skippedReason?: string;
}

function decodeHexString(hexRaw: string): string {
  const hex = hexRaw.replace(/\s+/g, "");
  const padded = hex.length % 2 === 1 ? `${hex}0` : hex;
  const bytes = new Uint8Array(padded.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(padded.slice(i * 2, i * 2 + 2), 16);
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }
  return decodeRawLatin1(bytes);
}

const ESCAPE_MAP: Record<string, number> = {
  n: 0x0a,
  r: 0x0d,
  t: 0x09,
  b: 0x08,
  f: 0x0c,
};

function readPdfEscape(dict: string, slashIdx: number, out: number[]): number {
  const next = dict[slashIdx + 1] ?? "";
  if (next === "\r" && dict[slashIdx + 2] === "\n") return slashIdx + 3;
  if (next === "\n" || next === "\r") return slashIdx + 2;
  const mapped = ESCAPE_MAP[next];
  if (mapped !== undefined) {
    out.push(mapped);
    return slashIdx + 2;
  }
  if (/[0-7]/.test(next)) {
    const oct = /^[0-7]{1,3}/.exec(dict.slice(slashIdx + 1))?.[0] ?? "";
    out.push(Number.parseInt(oct, 8) & 0xff);
    return slashIdx + 1 + oct.length;
  }
  out.push((next.charCodeAt(0) || 0) & 0xff);
  return slashIdx + 2;
}

function parsePdfLiteralBytes(dict: string, openParenIdx: number): Uint8Array {
  const out: number[] = [];
  let depth = 1;
  let i = openParenIdx + 1;
  while (i < dict.length && depth > 0) {
    const ch = dict[i] ?? "";
    if (ch === "\\") {
      i = readPdfEscape(dict, i, out);
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) break;
    }
    out.push(ch.charCodeAt(0) & 0xff);
    i += 1;
  }
  return new Uint8Array(out);
}

function readPdfStringField(dict: string, key: string): string {
  const keyMatch = new RegExp(`/${key}\\s*([(<])`).exec(dict);
  if (!keyMatch?.[1]) return "";
  const tokenIdx = keyMatch.index + keyMatch[0].length - 1;
  if (keyMatch[1] === "(") {
    const bytes = parsePdfLiteralBytes(dict, tokenIdx);
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
      return new TextDecoder("utf-16be").decode(bytes.subarray(2));
    }
    return decodeRawLatin1(bytes);
  }
  const closeIdx = dict.indexOf(">", tokenIdx + 1);
  if (closeIdx === -1) return "";
  return decodeHexString(dict.slice(tokenIdx + 1, closeIdx));
}

function decodePdfName(raw: string): string {
  return raw.replace(/#([0-9A-Fa-f]{2})/g, (_, h: string) =>
    String.fromCharCode(Number.parseInt(h, 16)),
  );
}

/** Parses PDF `/Filter` supporting both single name and array syntax (#499). */
function parseStreamFilters(header: string): string[] {
  const arrayMatch = /\/Filter\s*\[([^\]]*)\]/.exec(header);
  if (arrayMatch?.[1] !== undefined) {
    return [...arrayMatch[1].matchAll(/\/([^\s/<>[\]()]+)/g)].map((m) => decodePdfName(m[1] ?? ""));
  }
  const singleMatch = /\/Filter\s*\/([^\s/<>[\]()]+)/.exec(header);
  return singleMatch?.[1] ? [decodePdfName(singleMatch[1])] : [];
}

async function decodeAttachmentStream(
  header: string,
  rawBytes: Uint8Array,
  maxBytes: number,
): Promise<{ data: Uint8Array; compressed: boolean; skippedReason?: string }> {
  const filters = parseStreamFilters(header);
  if (filters.length === 0) {
    if (rawBytes.byteLength > maxBytes) {
      return {
        data: new Uint8Array(0),
        compressed: false,
        skippedReason: `Attachment exceeds size limit (${maxBytes} bytes).`,
      };
    }
    return { data: rawBytes, compressed: false };
  }
  if (filters.length === 1 && filters[0] === "FlateDecode") {
    const inflated = await zlibInflateAsync(rawBytes, maxBytes);
    if (!inflated) {
      return {
        data: new Uint8Array(0),
        compressed: true,
        skippedReason: `FlateDecode attachment failed or exceeded size limit (${maxBytes} bytes).`,
      };
    }
    return { data: inflated, compressed: false };
  }
  // Never mark streams with unsupported or multi-stage filters as decompressed (#499).
  return { data: rawBytes, compressed: true };
}

async function parseSingleAttachment(
  obj: ParsedIndirectObject,
  objMap: ReadonlyMap<number, ParsedIndirectObject>,
  maxBytes: number,
): Promise<PdfAttachment | null> {
  if (!hasPdfByteToken(obj.bodyBytes, "/EF")) return null;
  const body = decodeRawLatin1(obj.bodyBytes);
  if (!body.includes("/Filespec") && !body.includes("/EF")) return null;
  const efMatch = /\/EF\s*<<[\s\S]*?\/(?:UF|F)\s+(\d+)\s+\d+\s+R/.exec(body);
  if (!efMatch?.[1]) return null;
  const streamObjNum = Number.parseInt(efMatch[1], 10);
  const streamObj = objMap.get(streamObjNum);
  const split = streamObj ? splitObjectStream(streamObj.bodyBytes) : null;
  if (!streamObj || !split) return null;
  const header = decodeRawLatin1(streamObj.bodyBytes.subarray(0, split.dictEnd));
  const rawBytes = streamObj.bodyBytes.slice(split.dataStart, split.dataEnd);
  const fileName =
    readPdfStringField(body, "UF") ||
    readPdfStringField(body, "F") ||
    `attachment-${streamObjNum}.bin`;
  const description = readPdfStringField(body, "Desc");
  const subtypeMatch = /\/Subtype\s*\/([^\s/<>[\]()]+)/.exec(header);
  const mimeType = subtypeMatch?.[1] ? decodePdfName(subtypeMatch[1]) : "application/octet-stream";
  const { data, compressed, skippedReason } = await decodeAttachmentStream(
    header,
    rawBytes,
    maxBytes,
  );
  return {
    id: `att-${streamObjNum}`,
    fileName,
    mimeType,
    size: data.byteLength,
    description,
    data,
    compressed,
    ...(skippedReason ? { skippedReason } : {}),
  };
}

/**
 * Extracts embedded PDF attachments using the latest indirect object definitions
 * across incremental updates (#498), decodes `/Filter` arrays (#499), and enforces
 * per-file and total decompression size limits (#989).
 */
export async function extractPdfAttachments(
  bytes: Uint8Array,
  options?: { maxAttachmentBytes?: number; maxTotalBytes?: number },
): Promise<PdfAttachment[]> {
  // Never emit garbled ciphertext attachment names/data from encrypted raw bytes (#534).
  if (hasTrailerEncryptBytes(bytes)) return [];
  // Do not bail out early when /ObjStm is present: /EF may live inside a compressed object stream (#887).
  if (!hasPdfByteToken(bytes, "/EF") && !hasObjStmToken(bytes)) return [];
  const maxFile = options?.maxAttachmentBytes ?? MAX_ATTACHMENT_BYTES;
  const maxTotal = options?.maxTotalBytes ?? MAX_TOTAL_ATTACHMENTS_BYTES;
  const objMap = new Map<number, ParsedIndirectObject>();
  for (const obj of parseAllPdfObjects(bytes)) {
    objMap.set(obj.objectNumber, obj);
  }
  const attachments: PdfAttachment[] = [];
  let totalDecoded = 0;
  for (const obj of objMap.values()) {
    const remaining = Math.max(0, maxTotal - totalDecoded);
    const att = await parseSingleAttachment(obj, objMap, Math.min(maxFile, remaining));
    if (!att) continue;
    totalDecoded += att.data.byteLength;
    attachments.push(att);
  }
  return attachments;
}

export interface PdfAttachmentMeta {
  id: string;
  fileName: string;
  mimeType: string;
  compressedSize: number;
  description: string;
  compressed: boolean;
}

function parseAttachmentMetaEntry(
  obj: ParsedIndirectObject,
  objMap: ReadonlyMap<number, ParsedIndirectObject>,
): PdfAttachmentMeta | null {
  if (!hasPdfByteToken(obj.bodyBytes, "/EF")) return null;
  const body = decodeRawLatin1(obj.bodyBytes);
  if (!body.includes("/Filespec") && !body.includes("/EF")) return null;
  const efMatch = /\/EF\s*<<[\s\S]*?\/(?:UF|F)\s+(\d+)\s+\d+\s+R/.exec(body);
  if (!efMatch?.[1]) return null;
  const streamObjNum = Number.parseInt(efMatch[1], 10);
  const streamObj = objMap.get(streamObjNum);
  const split = streamObj ? splitObjectStream(streamObj.bodyBytes) : null;
  if (!streamObj || !split) return null;
  const header = decodeRawLatin1(streamObj.bodyBytes.subarray(0, split.dictEnd));
  const filters = parseStreamFilters(header);
  const subtypeMatch = /\/Subtype\s*\/([^\s/<>[\]()]+)/.exec(header);
  return {
    id: `att-${streamObjNum}`,
    fileName:
      readPdfStringField(body, "UF") ||
      readPdfStringField(body, "F") ||
      `attachment-${streamObjNum}.bin`,
    mimeType: subtypeMatch?.[1] ? decodePdfName(subtypeMatch[1]) : "application/octet-stream",
    compressedSize: split.dataEnd - split.dataStart,
    description: readPdfStringField(body, "Desc"),
    compressed: filters.length > 0,
  };
}

/**
 * Lists embedded PDF attachment metadata without decompressing stream payloads (#989).
 */
export function listPdfAttachments(bytes: Uint8Array): PdfAttachmentMeta[] {
  if (hasTrailerEncryptBytes(bytes)) return [];
  if (!hasPdfByteToken(bytes, "/EF") && !hasObjStmToken(bytes)) return [];
  const objMap = new Map<number, ParsedIndirectObject>();
  for (const obj of parseAllPdfObjects(bytes)) objMap.set(obj.objectNumber, obj);
  const items: PdfAttachmentMeta[] = [];
  for (const obj of objMap.values()) {
    const meta = parseAttachmentMetaEntry(obj, objMap);
    if (meta) items.push(meta);
  }
  return items;
}

export function formatAttachmentSize(sizeBytes: number): string {
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`;
  return `${(sizeBytes / (1024 * 1024)).toFixed(2)} MB`;
}

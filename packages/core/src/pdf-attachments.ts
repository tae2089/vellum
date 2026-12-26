import { linkedFileSpecs } from "./pdf-attachment-paths.js";
import {
  attachmentDictionary,
  attachmentFields,
  attachmentReference,
  attachmentValue,
  type PdfObjectMap,
} from "./pdf-attachment-values.js";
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
  /** Opaque ID for this file specification in the current document revision. */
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

function readPdfString(value: string): string {
  if (value.startsWith("(") && value.endsWith(")")) {
    const bytes = parsePdfLiteralBytes(value, 0);
    if (bytes[0] === 0xfe && bytes[1] === 0xff) {
      return new TextDecoder("utf-16be").decode(bytes.subarray(2));
    }
    return decodeRawLatin1(bytes);
  }
  if (/^<[0-9a-fA-F\s]*>$/.test(value)) return decodeHexString(value.slice(1, -1));
  return "";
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

interface AttachmentSource {
  meta: PdfAttachmentMeta;
  header: string;
  payload: Uint8Array;
}

function attachmentSource(dictionary: string, objects: PdfObjectMap): AttachmentSource | null {
  const spec = attachmentFields(dictionary);
  const embedded = attachmentFields(attachmentValue(spec.get("EF"), objects));
  const stream =
    attachmentReference(embedded.get("UF"), objects) ??
    attachmentReference(embedded.get("F"), objects);
  if (!stream) return null;
  const header = attachmentDictionary(stream);
  const fields = attachmentFields(header);
  const length = attachmentValue(fields.get("Length"), objects);
  // Never offer a prefix as a successful extraction when the declared length
  // is missing or unreadable. The encoded length includes any payload EOL.
  if (!/^\+?\d{1,10}$/.test(length)) return null;
  const split = splitObjectStream(stream.bodyBytes, Number(length));
  if (!split) return null;
  const text = (key: string) => readPdfString(attachmentValue(spec.get(key), objects));
  const subtype = fields.get("Subtype");
  const payload = stream.bodyBytes.subarray(split.dataStart, split.dataEnd);
  return {
    meta: {
      id: `att-${stream.objectNumber}`,
      fileName: text("UF") || text("F") || `attachment-${stream.objectNumber}.bin`,
      description: text("Desc"),
      mimeType: subtype?.startsWith("/")
        ? decodePdfName(subtype.slice(1))
        : "application/octet-stream",
      compressedSize: payload.byteLength,
      compressed: parseStreamFilters(header).length > 0,
    },
    header,
    payload,
  };
}

function* attachmentSources(bytes: Uint8Array): Generator<AttachmentSource> {
  if (hasTrailerEncryptBytes(bytes)) return;
  // The Filespec may be inside a compressed object stream (#887).
  if (!hasPdfByteToken(bytes, "/EF") && !hasObjStmToken(bytes)) return;
  const objects = new Map<number, ParsedIndirectObject>();
  for (const obj of parseAllPdfObjects(bytes)) objects.set(obj.objectNumber, obj);
  // Keep legacy IDs for unshared streams. Determine collisions before exposing
  // any IDs, independently of decode success or extraction size limits.
  const sources: Array<{ source: AttachmentSource; key: string }> = [];
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const { dictionary, key } of linkedFileSpecs(bytes, objects)) {
    const source = attachmentSource(dictionary, objects);
    if (!source) continue;
    const { id } = source.meta;
    if (seen.has(id)) shared.add(id);
    seen.add(id);
    sources.push({ source, key });
  }
  for (const { source, key } of sources) {
    if (shared.has(source.meta.id)) source.meta.id += `-${key}`;
    yield source;
  }
}

/**
 * Extracts linked attachments from the active PDF catalog using the latest object definitions
 * across incremental updates (#498), decodes `/Filter` arrays (#499), and enforces
 * per-file and total decompression size limits (#989).
 */
export async function extractPdfAttachments(
  bytes: Uint8Array,
  options?: { maxAttachmentBytes?: number; maxTotalBytes?: number },
): Promise<PdfAttachment[]> {
  const maxFile = options?.maxAttachmentBytes ?? MAX_ATTACHMENT_BYTES;
  const maxTotal = options?.maxTotalBytes ?? MAX_TOTAL_ATTACHMENTS_BYTES;
  const attachments: PdfAttachment[] = [];
  let totalDecoded = 0;
  for (const { meta, header, payload } of attachmentSources(bytes)) {
    const remaining = Math.max(0, maxTotal - totalDecoded);
    const decoded = await decodeAttachmentStream(
      header,
      payload.slice(),
      Math.min(maxFile, remaining),
    );
    const { id, fileName, mimeType, description } = meta;
    const size = decoded.data.byteLength;
    totalDecoded += size;
    attachments.push({ id, fileName, mimeType, description, size, ...decoded });
  }
  return attachments;
}

export interface PdfAttachmentMeta {
  /** Matches PdfAttachment.id for the same file specification and document revision. */
  id: string;
  fileName: string;
  mimeType: string;
  compressedSize: number;
  description: string;
  compressed: boolean;
}

/** Lists linked PDF attachments without decompressing stream payloads (#989). */
export function listPdfAttachments(bytes: Uint8Array): PdfAttachmentMeta[] {
  return Array.from(attachmentSources(bytes), (source) => source.meta);
}

export function formatAttachmentSize(sizeBytes: number): string {
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`;
  return `${(sizeBytes / (1024 * 1024)).toFixed(2)} MB`;
}

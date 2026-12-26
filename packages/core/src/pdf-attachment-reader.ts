import { VellumError } from "./errors.js";
import { linkedFileSpecs } from "./pdf-attachment-paths.js";
import {
  attachmentDictionary,
  attachmentFields,
  attachmentReference,
  attachmentValue,
  type PdfObjectMap,
} from "./pdf-attachment-values.js";
import { zlibInflateAsync } from "./pdf-flate.js";
import { splitObjectStream } from "./pdf-object-parser.js";
import { decodeRawLatin1 } from "./pdf-raw-latin1.js";
import type { PdfToolObjects } from "./pdf-tool-objects.js";

export const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;
export const MAX_TOTAL_ATTACHMENTS_BYTES = 150 * 1024 * 1024;
const MAX_ATTACHMENTS = 256;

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

interface AttachmentSource {
  meta: PdfAttachmentMeta;
  streamNumber: number;
  flate: boolean;
  payload: Uint8Array;
}

type Decoded = Pick<PdfAttachment, "data" | "compressed" | "skippedReason">;

function skipped(compressed: boolean, limit: number): Decoded {
  return {
    data: new Uint8Array(0),
    compressed,
    skippedReason: `Attachment exceeds size limit (${limit} bytes).`,
  };
}

async function decodeAttachmentStream(source: AttachmentSource, limit: number): Promise<Decoded> {
  const { payload, meta } = source;
  if (!source.flate) {
    // Unsupported filter chains are returned as encoded bytes, subject to the same limits.
    if (payload.byteLength > limit) return skipped(meta.compressed, limit);
    return { data: payload, compressed: meta.compressed };
  }
  if (!limit) return skipped(true, limit);
  const data = await zlibInflateAsync(payload, limit).catch(() => null);
  if (!data) {
    return {
      data: new Uint8Array(0),
      compressed: true,
      skippedReason: `FlateDecode attachment failed or exceeded size limit (${limit} bytes).`,
    };
  }
  return { data, compressed: false };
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
  const filters = parseStreamFilters(header);
  return {
    meta: {
      id: `att-${stream.objectNumber}`,
      fileName: text("UF") || text("F") || `attachment-${stream.objectNumber}.bin`,
      description: text("Desc"),
      mimeType: subtype?.startsWith("/")
        ? decodePdfName(subtype.slice(1))
        : "application/octet-stream",
      compressedSize: payload.byteLength,
      compressed: filters.length > 0,
    },
    streamNumber: stream.objectNumber,
    flate: filters.length === 1 && filters[0] === "FlateDecode",
    payload,
  };
}

function* attachmentSources(input: PdfToolObjects): Generator<AttachmentSource> {
  const objects = input.forToken("/EF");
  if (!objects) return;
  // Keep legacy IDs for unshared streams. Determine collisions before exposing
  // any IDs, independently of decode success or extraction size limits.
  const sources: Array<{ source: AttachmentSource; key: string }> = [];
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const { dictionary, key } of linkedFileSpecs(input.bytes, objects)) {
    const source = attachmentSource(dictionary, objects);
    if (!source) continue;
    if (sources.length === MAX_ATTACHMENTS) {
      throw new VellumError("PDF_ATTACHMENT_LIMIT_EXCEEDED", "Too many PDF attachments.", {
        details: { limit: MAX_ATTACHMENTS },
      });
    }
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

export interface PdfAttachmentMeta {
  /** Matches PdfAttachment.id for the same file specification and document revision. */
  id: string;
  fileName: string;
  mimeType: string;
  compressedSize: number;
  description: string;
  compressed: boolean;
}

interface AttachmentOptions {
  maxAttachmentBytes?: number;
  maxTotalBytes?: number;
}

function byteLimit(value: number | undefined, fallback: number) {
  return value === undefined || !Number.isFinite(value) ? fallback : Math.max(0, Math.floor(value));
}

/** Build a metadata-only index. Payloads remain views until their IDs are requested. */
export function openAttachmentReader(input: PdfToolObjects, options?: AttachmentOptions) {
  const maxFile = byteLimit(options?.maxAttachmentBytes, MAX_ATTACHMENT_BYTES);
  const maxTotal = byteLimit(options?.maxTotalBytes, MAX_TOTAL_ATTACHMENTS_BYTES);
  const sources = new Map<string, AttachmentSource>();
  const list: PdfAttachmentMeta[] = [];
  for (const source of attachmentSources(input)) {
    sources.set(source.meta.id, source);
    list.push({ ...source.meta });
  }

  // One stream can back several distinct Filespecs. Charge work once per
  // stream, but reserve output space for each ID in the extraction result.
  const streams = new Map<number, Decoded>();
  const returned = new Set<string>();
  let processedBytes = 0;
  let returnedBytes = 0;
  async function extract(source: AttachmentSource): Promise<PdfAttachment> {
    const { streamNumber, meta } = source;
    const { id, fileName, mimeType, description } = meta;
    const remaining = maxTotal - returnedBytes;
    let decoded = streams.get(streamNumber);
    if (!decoded) {
      const allowance = Math.min(maxFile, remaining, maxTotal - processedBytes);
      decoded = await decodeAttachmentStream(source, allowance);
      // Reserve the entire attempted allowance on failure, including raw size skips.
      processedBytes += decoded.skippedReason ? allowance : decoded.data.byteLength;
      streams.set(streamNumber, decoded);
    }
    if (!returned.has(id)) {
      if (decoded.data.byteLength > remaining) decoded = skipped(meta.compressed, remaining);
      else {
        returned.add(id);
        returnedBytes += decoded.data.byteLength;
      }
    }
    // Neither source views (including Node Buffers) nor decoded cache entries
    // may be mutated or detached by a consumer transferring the returned data.
    const data = new Uint8Array(decoded.data);
    return { id, fileName, mimeType, description, ...decoded, data, size: data.byteLength };
  }

  // Serialize reservations as well as inflation, including overlapping reads of different IDs.
  let pending = Promise.resolve();
  function read(id: string): Promise<PdfAttachment> {
    const source = sources.get(id);
    if (!source)
      return Promise.reject(new VellumError("PDF_METADATA_FAILED", "Unknown attachment."));
    const result = pending.then(() => extract(source));
    pending = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  return { list, read };
}

export async function readPdfAttachments(
  input: PdfToolObjects,
  options?: AttachmentOptions,
): Promise<PdfAttachment[]> {
  const reader = openAttachmentReader(input, options);
  const attachments: PdfAttachment[] = [];
  for (const { id } of reader.list) attachments.push(await reader.read(id));
  return attachments;
}

export function readPdfAttachmentList(input: PdfToolObjects): PdfAttachmentMeta[] {
  return openAttachmentReader(input).list;
}

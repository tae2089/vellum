import { VellumError } from "../errors.js";
import { incompleteDicomPixels } from "./dicom-pixel-error.js";

export type DicomCompressedCodec =
  "jpeg-baseline" | "jpeg-extended" | "jpeg-lossless" | "jpeg2000-lossless" | "jpeg2000";

const COMPRESSED_CODECS = new Map<string, DicomCompressedCodec>([
  ["1.2.840.10008.1.2.4.50", "jpeg-baseline"],
  ["1.2.840.10008.1.2.4.51", "jpeg-extended"],
  ["1.2.840.10008.1.2.4.70", "jpeg-lossless"],
  ["1.2.840.10008.1.2.4.90", "jpeg2000-lossless"],
  ["1.2.840.10008.1.2.4.91", "jpeg2000"],
]);

/** Returns true if the Transfer Syntax UID identifies a JPEG or JPEG 2000 compressed stream. */
export function isCompressedDicomTransferSyntax(uid: string): boolean {
  return COMPRESSED_CODECS.has(uid.trim());
}

/** Maps a compressed DICOM Transfer Syntax UID to its codec identifier, or `null`. */
export function getDicomTransferSyntaxCodec(uid: string): DicomCompressedCodec | null {
  return COMPRESSED_CODECS.get(uid.trim()) ?? null;
}

function concatChunks(chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

function readBotOffsets(botBytes: Uint8Array): number[] {
  const dv = new DataView(botBytes.buffer, botBytes.byteOffset, botBytes.byteLength);
  const offsets: number[] = [];
  for (let i = 0; i + 4 <= botBytes.byteLength; i += 4) {
    offsets.push(dv.getUint32(i, true));
  }
  return offsets;
}

function isJpegSoi(data: Uint8Array): boolean {
  return data.byteLength >= 2 && data[0] === 0xff && data[1] === 0xd8;
}

function groupFragmentsWithoutBot(
  fragments: ReadonlyArray<{ offset: number; data: Uint8Array }>,
  numberOfFrames?: number,
): Uint8Array[] {
  if (fragments.length === 0) return [];
  // When BOT is empty and fragments start with JPEG SOI (0xFFD8), group continuation fragments (#832).
  if (isJpegSoi(fragments[0]?.data ?? new Uint8Array(0))) {
    const grouped: Uint8Array[][] = [];
    for (const frag of fragments) {
      if (isJpegSoi(frag.data) || grouped.length === 0) grouped.push([frag.data]);
      else grouped.at(-1)?.push(frag.data);
    }
    return grouped.map(concatChunks);
  }
  if (numberOfFrames === 1 && fragments.length > 1) {
    return [concatChunks(fragments.map((f) => f.data))];
  }
  return fragments.map((f) => f.data);
}

function groupFragmentsByBot(
  fragments: ReadonlyArray<{ offset: number; data: Uint8Array }>,
  botOffsets: readonly number[],
  numberOfFrames?: number,
): Uint8Array[] {
  if (botOffsets.length === 0) {
    return groupFragmentsWithoutBot(fragments, numberOfFrames);
  }
  const frames: Uint8Array[] = [];
  for (let i = 0; i < botOffsets.length; i++) {
    const start = botOffsets[i] ?? 0;
    const end = botOffsets[i + 1] ?? Number.POSITIVE_INFINITY;
    const parts = fragments.filter((f) => f.offset >= start && f.offset < end).map((f) => f.data);
    if (parts.length > 0) frames.push(concatChunks(parts));
  }
  return frames;
}

/**
 * Extracts individual compressed frame byte payloads from DICOM encapsulated pixel data,
 * reading the Basic Offset Table (`FFFE,E000`), grouping multi-fragment frames when BOT is
 * empty (using JPEG SOI markers or `numberOfFrames`), and stopping at `FFFE,E0DD` (#832).
 */
export function extractEncapsulatedDicomFrames(
  pixelData: Uint8Array,
  numberOfFrames?: number,
): Uint8Array[] {
  const dv = new DataView(pixelData.buffer, pixelData.byteOffset, pixelData.byteLength);
  let cursor = 0;
  let botOffsets: number[] = [];
  let seenBot = false;
  let dataOrigin = 0;
  const fragments: Array<{ offset: number; data: Uint8Array }> = [];

  while (cursor + 8 <= pixelData.byteLength) {
    const group = dv.getUint16(cursor, true);
    const elem = dv.getUint16(cursor + 2, true);
    const length = dv.getUint32(cursor + 4, true);
    cursor += 8;
    if (group === 0xfffe && elem === 0xe0dd) break;
    if (group !== 0xfffe || elem !== 0xe000) break;
    const end = Math.min(pixelData.byteLength, cursor + length);
    const payload = pixelData.subarray(cursor, end);
    if (!seenBot) {
      seenBot = true;
      botOffsets = readBotOffsets(payload);
      dataOrigin = end;
    } else {
      fragments.push({ offset: cursor - 8 - dataOrigin, data: payload });
    }
    cursor = end;
  }
  return groupFragmentsByBot(fragments, botOffsets, numberOfFrames);
}

export interface DecodedDicomFrame {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

export type DicomFrameDecoderFn = (
  frameBytes: Uint8Array,
  codec: DicomCompressedCodec,
) => Promise<DecodedDicomFrame>;

/**
 * Decodes a compressed DICOM frame using a supplied custom decoder or browser
 * `createImageBitmap` + `OffscreenCanvas` (for JPEG Baseline/Extended).
 */
export async function decodeCompressedDicomFrame(
  frameBytes: Uint8Array,
  codec: DicomCompressedCodec,
  customDecoder?: DicomFrameDecoderFn,
): Promise<DecodedDicomFrame> {
  if (customDecoder) return customDecoder(frameBytes, codec);
  const isBrowserJpeg =
    (codec === "jpeg-baseline" || codec === "jpeg-extended") &&
    typeof createImageBitmap === "function" &&
    typeof OffscreenCanvas === "function";
  if (!isBrowserJpeg) {
    throw new VellumError(
      "UNSUPPORTED_FORMAT",
      `Codec "${codec}" requires a custom DICOM decoder plugin in this runtime.`,
    );
  }
  const copy = new Uint8Array(frameBytes.byteLength);
  copy.set(frameBytes);
  const bitmap = await createImageBitmap(new Blob([copy], { type: "image/jpeg" }));
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new VellumError(
        "RENDER_FAILED",
        "Failed to acquire 2D context for DICOM frame decode.",
      );
    }
    ctx.drawImage(bitmap, 0, 0);
    const img = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    return { width: bitmap.width, height: bitmap.height, rgba: img.data };
  } finally {
    bitmap.close();
  }
}

/** Decodes all encapsulated compressed DICOM frames into RGBA buffers via `decodeCompressedDicomFrame` (#832). */
export async function decodeAllCompressedDicomFrames(
  frames: readonly Uint8Array[],
  codec: DicomCompressedCodec,
  customDecoder?: DicomFrameDecoderFn,
): Promise<{ width: number; height: number; rgbaFrames: Uint8ClampedArray[] }> {
  if (frames.length === 0) {
    throw incompleteDicomPixels(`Compressed DICOM (${codec}) contains no frames.`);
  }
  const rgbaFrames: Uint8ClampedArray[] = [];
  let width = 0;
  let height = 0;
  for (const frame of frames) {
    const decoded = await decodeCompressedDicomFrame(frame, codec, customDecoder);
    width ||= decoded.width;
    height ||= decoded.height;
    const sameSize =
      width > 0 && height > 0 && decoded.width === width && decoded.height === height;
    if (!sameSize || decoded.rgba.length !== width * height * 4) {
      throw incompleteDicomPixels();
    }
    rgbaFrames.push(decoded.rgba);
  }
  return { width, height, rgbaFrames };
}

export interface DicomWebClientOptions {
  baseUrl: string;
  headers?: Record<string, string>;
  fetchImpl?: typeof fetch;
  /** Explicitly allow non-localhost `http://` endpoints (default: `false`, #906). */
  allowInsecureHttp?: boolean;
  /** Max response size in bytes (default: `100 MiB`, #906). */
  maxResponseBytes?: number;
  /** Optional request timeout in milliseconds (#906). */
  timeoutMs?: number;
  /** Optional AbortSignal for cancelling requests (#906). */
  signal?: AbortSignal;
}

export interface DicomWebStudySummary {
  studyUid: string;
  patientName: string;
  studyDate: string;
  modality: string;
}

export interface DicomWebSeriesSummary {
  seriesUid: string;
  modality: string;
  description: string;
}

function readTagString(obj: Record<string, unknown>, tag: string): string {
  const entry = obj[tag];
  if (!entry || typeof entry !== "object") return "";
  const valArr = (entry as Record<string, unknown>)["Value"];
  const first = Array.isArray(valArr) ? valArr[0] : undefined;
  if (typeof first === "string") return first;
  if (first && typeof first === "object") {
    const alpha = (first as Record<string, unknown>)["Alphabetic"];
    if (alpha !== undefined) return String(alpha);
  }
  return "";
}

function findBytes(haystack: Uint8Array, needle: Uint8Array, start = 0): number {
  const limit = haystack.byteLength - needle.byteLength;
  for (let i = start; i <= limit; i++) {
    let ok = true;
    for (let j = 0; j < needle.byteLength; j++) {
      if (haystack[i + j] !== needle[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return i;
  }
  return -1;
}

function unwrapMultipartBody(raw: Uint8Array, contentType: string): Uint8Array {
  const match = /boundary\s*=\s*"?([^";\s]+)"?/i.exec(contentType);
  if (!match?.[1]) return raw;
  const enc = new TextEncoder();
  const boundary = enc.encode(`--${match[1]}`);
  const first = findBytes(raw, boundary, 0);
  if (first < 0) return raw;
  const hdrEnd = findBytes(raw, enc.encode("\r\n\r\n"), first);
  if (hdrEnd < 0) return raw;
  const payloadStart = hdrEnd + 4;
  const next = findBytes(raw, boundary, payloadStart);
  if (next < 0) return raw.subarray(payloadStart);
  const trimmedEnd = next >= 2 && raw[next - 2] === 13 && raw[next - 1] === 10 ? next - 2 : next;
  return raw.subarray(payloadStart, trimmedEnd);
}

/** Lightweight QIDO-RS / WADO-RS DICOMweb client enforcing HTTPS, size cap, and cancellation (#769, #906). */
export class DicomWebClient {
  private readonly baseUrl: string;
  private readonly headers: Record<string, string>;
  private readonly fetchImpl: typeof fetch;
  private readonly maxResponseBytes: number;
  private readonly timeoutMs?: number;
  private readonly signal?: AbortSignal;

  constructor(options: DicomWebClientOptions) {
    const trimmed = options.baseUrl.replace(/\/+$/, "");
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new VellumError("FETCH_FAILED", "Invalid DICOMweb baseUrl.");
    }
    const isLocal =
      parsed.hostname === "localhost" ||
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "::1";
    const isHttp = parsed.protocol === "http:";
    const isHttps = parsed.protocol === "https:";
    if (!isHttps && !(isHttp && (isLocal || options.allowInsecureHttp))) {
      throw new VellumError("FETCH_FAILED", "DICOMweb baseUrl must use HTTPS.");
    }
    this.baseUrl = trimmed;
    this.headers = { ...(options.headers ?? {}) };
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.maxResponseBytes = options.maxResponseBytes ?? 100 * 1024 * 1024;
    if (options.timeoutMs !== undefined) this.timeoutMs = options.timeoutMs;
    if (options.signal) this.signal = options.signal;
  }

  private async guardedFetch(url: string, accept: string, label: string): Promise<Response> {
    const ctrl = new AbortController();
    const timer =
      this.timeoutMs !== undefined
        ? setTimeout(() => ctrl.abort(new Error("Request timed out")), this.timeoutMs)
        : undefined;
    const onAbort = () => ctrl.abort(this.signal?.reason);
    if (this.signal) {
      if (this.signal.aborted) ctrl.abort(this.signal.reason);
      else this.signal.addEventListener("abort", onAbort, { once: true });
    }
    try {
      const res = await this.fetchImpl(url, {
        headers: { accept, ...this.headers },
        signal: ctrl.signal,
      });
      if (!res.ok) throw new VellumError("FETCH_FAILED", `${label} failed: HTTP ${res.status}`);
      const declared = Number(res.headers.get("content-length") ?? "0");
      if (Number.isFinite(declared) && declared > this.maxResponseBytes) {
        throw new VellumError("FETCH_FAILED", `${label} response exceeds maxResponseBytes.`);
      }
      return res;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      this.signal?.removeEventListener("abort", onAbort);
    }
  }

  private async readBoundedBytes(res: Response, label: string): Promise<Uint8Array> {
    const raw = new Uint8Array(await res.arrayBuffer());
    if (raw.byteLength > this.maxResponseBytes) {
      throw new VellumError("FETCH_FAILED", `${label} response exceeds maxResponseBytes.`);
    }
    return raw;
  }

  async searchStudies(params: Record<string, string> = {}): Promise<DicomWebStudySummary[]> {
    const query = new URLSearchParams(params).toString();
    const url = `${this.baseUrl}/studies${query ? `?${query}` : ""}`;
    const res = await this.guardedFetch(url, "application/dicom+json", "QIDO-RS searchStudies");
    const list = JSON.parse(
      new TextDecoder("utf-8").decode(await this.readBoundedBytes(res, "QIDO-RS searchStudies")),
    ) as Array<Record<string, unknown>>;
    return list.map((item) => ({
      studyUid: readTagString(item, "0020000D"),
      patientName: readTagString(item, "00100010"),
      studyDate: readTagString(item, "00080020"),
      modality: readTagString(item, "00080061") || readTagString(item, "00080060"),
    }));
  }

  async searchSeries(studyUid: string): Promise<DicomWebSeriesSummary[]> {
    const url = `${this.baseUrl}/studies/${encodeURIComponent(studyUid)}/series`;
    const res = await this.guardedFetch(url, "application/dicom+json", "QIDO-RS searchSeries");
    const list = JSON.parse(
      new TextDecoder("utf-8").decode(await this.readBoundedBytes(res, "QIDO-RS searchSeries")),
    ) as Array<Record<string, unknown>>;
    return list.map((item) => ({
      seriesUid: readTagString(item, "0020000E"),
      modality: readTagString(item, "00080060"),
      description: readTagString(item, "0008103E"),
    }));
  }

  async retrieveInstance(studyUid: string, seriesUid: string, sopUid: string): Promise<Uint8Array> {
    const url = `${this.baseUrl}/studies/${encodeURIComponent(studyUid)}/series/${encodeURIComponent(seriesUid)}/instances/${encodeURIComponent(sopUid)}`;
    const res = await this.guardedFetch(
      url,
      'multipart/related; type="application/dicom", application/dicom',
      "WADO-RS retrieveInstance",
    );
    const raw = await this.readBoundedBytes(res, "WADO-RS retrieveInstance");
    const ct = res.headers.get("content-type") ?? "";
    return ct.toLowerCase().includes("multipart/related") ? unwrapMultipartBody(raw, ct) : raw;
  }

  async retrieveRenderedFrame(
    studyUid: string,
    seriesUid: string,
    sopUid: string,
    frameNumber = 1,
  ): Promise<Uint8Array> {
    const url = `${this.baseUrl}/studies/${encodeURIComponent(studyUid)}/series/${encodeURIComponent(seriesUid)}/instances/${encodeURIComponent(sopUid)}/frames/${frameNumber}/rendered`;
    const res = await this.guardedFetch(
      url,
      "image/jpeg, image/png",
      "WADO-RS retrieveRenderedFrame",
    );
    return this.readBoundedBytes(res, "WADO-RS retrieveRenderedFrame");
  }
}

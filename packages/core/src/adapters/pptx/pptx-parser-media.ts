import { VellumError } from "../../errors.js";
import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { formatChartWarnings } from "../office-chart/chart-warnings.js";
import { attachChartUserShapes, chartDrawingPictures } from "../office-chart/extras/index.js";
import { type OoxmlChart, parseOoxmlChartXml } from "../office-charts-omml.js";
import { collectUnrenderableMediaWarnings } from "../office-image-bitmap.js";
import {
  readZipEntryBytes,
  readZipEntryText,
  ZIP_MAX_ENTRY_BYTES,
  ZIP_MAX_TOTAL_BYTES,
  type ZipEntryMeta,
  type ZipReadBudget,
} from "../office-zip.js";
import { collectSlideMediaPaths } from "./pptx-geometry.js";
import { findEntry } from "./pptx-helpers.js";
import { parsePptxRels } from "./pptx-links.js";
import { unavailablePictureLabel } from "./pptx-shape/picture-relationship.js";
import type { PptxSlide } from "./pptx-types.js";

const LFH_SIGNATURE = 0x04034b50;
const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;
const UNRENDERED_AV_RE = /\.(?:mp4|mov|avi|wmv|mkv|webm|m4v|mp3|wav|m4a|ogg|flac)$/i;

export interface LoadReferencedMediaOptions {
  maxEntryBytes?: number;
  maxTotalBytes?: number;
}

export function assertPptxArchiveBudget(entries: readonly ZipEntryMeta[]): void {
  let total = 0;
  for (const entry of entries) {
    if (UNRENDERED_AV_RE.test(entry.name)) continue;
    total += entry.uncompressedSize;
    if (total > ZIP_MAX_TOTAL_BYTES) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `ZIP archive exceeds maximum decompressed size limit (${ZIP_MAX_TOTAL_BYTES} bytes).`,
      );
    }
  }
}

function totalBudgetError(budget: ZipReadBudget, maxTotalBytes: number): VellumError {
  return new VellumError(
    budget.useFallbackLimits ? "OFFICE_FALLBACK_LIMIT" : "DOCUMENT_OPEN_FAILED",
    `ZIP archive exceeds maximum decompressed size limit (${maxTotalBytes} bytes).`,
    { details: { remainingBytes: 0, limit: maxTotalBytes } },
  );
}

function isEntryLimitError(err: unknown): boolean {
  return (
    err instanceof VellumError &&
    err.code === "DOCUMENT_OPEN_FAILED" &&
    err.details?.reason === "zip_entry_limit"
  );
}

function getLocalPayloadSlice(bytes: Uint8Array, entry: ZipEntryMeta): Uint8Array | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const offset = entry.localHeaderOffset;
  if (offset + 30 > bytes.length || view.getUint32(offset, true) !== LFH_SIGNATURE) {
    return null;
  }
  const nameLen = view.getUint16(offset + 26, true);
  const extraLen = view.getUint16(offset + 28, true);
  const dataStart = offset + 30 + nameLen + extraLen;
  if (dataStart > bytes.length) return null;
  const dataEnd = Math.min(bytes.length, dataStart + entry.compressedSize);
  return bytes.subarray(dataStart, dataEnd);
}

function toArrayBufferView(compressed: Uint8Array): Uint8Array<ArrayBuffer> {
  const isShared =
    typeof SharedArrayBuffer !== "undefined" && compressed.buffer instanceof SharedArrayBuffer;
  if (!isShared && compressed.buffer instanceof ArrayBuffer) {
    return compressed as Uint8Array<ArrayBuffer>;
  }
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  return copy;
}

async function countDeflateBytesUpTo(
  bytes: Uint8Array,
  entry: ZipEntryMeta,
  limit: number,
): Promise<{ consumed: number; exceededLimit: boolean }> {
  if (typeof DecompressionStream === "undefined") {
    return { consumed: 0, exceededLimit: false };
  }
  const raw = getLocalPayloadSlice(bytes, entry);
  if (!raw || raw.byteLength === 0) return { consumed: 0, exceededLimit: false };
  const chunkView = toArrayBufferView(raw);
  const stream = new DecompressionStream("deflate-raw");
  const readable = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      controller.enqueue(chunkView);
      controller.close();
    },
  }).pipeThrough(stream);
  const reader = readable.getReader();
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        return { consumed: total, exceededLimit: true };
      }
    }
  } catch {
    await reader.cancel().catch(() => {});
  }
  return { consumed: total, exceededLimit: false };
}

function accountSkippedLimitFailure(
  bytes: Uint8Array,
  entry: ZipEntryMeta,
  budget: ZipReadBudget,
  beforeRemaining: number,
  maxEntryBytes: number,
  maxTotalBytes: number,
): void {
  const entryLimit = Math.min(maxEntryBytes, beforeRemaining);
  if (entry.method === METHOD_STORED) {
    const raw = getLocalPayloadSlice(bytes, entry);
    const consumed = raw ? raw.byteLength : entryLimit + 1;
    if (consumed > beforeRemaining) {
      budget.remainingBytes = 0;
      throw totalBudgetError(budget, maxTotalBytes);
    }
    budget.remainingBytes = Math.max(0, beforeRemaining - consumed);
    return;
  }
  if (entry.method === METHOD_DEFLATE) {
    // collectInflatedBytes only throws on limit when decompressed bytes strictly exceed entryLimit.
    const consumed = entryLimit + 1;
    if (consumed > beforeRemaining) {
      budget.remainingBytes = 0;
      throw totalBudgetError(budget, maxTotalBytes);
    }
    budget.remainingBytes = Math.max(0, beforeRemaining - consumed);
  }
}

async function accountSkippedCorruptMedia(
  bytes: Uint8Array,
  entry: ZipEntryMeta,
  budget: ZipReadBudget,
  beforeRemaining: number,
  maxEntryBytes: number,
  maxTotalBytes: number,
): Promise<void> {
  if (entry.method !== METHOD_DEFLATE || budget.remainingBytes !== beforeRemaining) return;
  const entryLimit = Math.min(maxEntryBytes, beforeRemaining);
  const { consumed, exceededLimit } = await countDeflateBytesUpTo(bytes, entry, entryLimit);
  if (consumed > beforeRemaining || (exceededLimit && entryLimit >= beforeRemaining)) {
    budget.remainingBytes = 0;
    throw totalBudgetError(budget, maxTotalBytes);
  }
  budget.remainingBytes = Math.max(0, beforeRemaining - consumed);
}

function collectOversizedUnreferencedWarnings(
  entries: readonly ZipEntryMeta[],
  referenced: ReadonlySet<string>,
): string[] {
  const lowerRef = new Set([...referenced].map((p) => p.toLowerCase()));
  const out: string[] = [];
  for (const entry of entries) {
    if (
      entry.name.toLowerCase().startsWith("ppt/media/") &&
      !lowerRef.has(entry.name.toLowerCase()) &&
      entry.uncompressedSize > ZIP_MAX_ENTRY_BYTES
    ) {
      out.push(`Skipped oversized unreferenced media "${entry.name}".`);
    }
  }
  return out;
}

function collectPresentationMediaPaths(slides: readonly PptxSlide[]): Set<string> {
  const referenced = new Set<string>();
  for (const slide of slides) {
    for (const path of collectSlideMediaPaths(slide)) referenced.add(path);
  }
  return referenced;
}

async function handleSkippedMediaError(
  err: unknown,
  bytes: Uint8Array,
  entry: ZipEntryMeta,
  budget: ZipReadBudget,
  beforeRemaining: number,
  maxEntryBytes: number,
  maxTotalBytes: number,
): Promise<string> {
  if (err instanceof VellumError && err.code === "OFFICE_FALLBACK_LIMIT") throw err;
  if (isEntryLimitError(err)) {
    accountSkippedLimitFailure(bytes, entry, budget, beforeRemaining, maxEntryBytes, maxTotalBytes);
  } else {
    await accountSkippedCorruptMedia(
      bytes,
      entry,
      budget,
      beforeRemaining,
      maxEntryBytes,
      maxTotalBytes,
    );
  }
  return err instanceof Error ? err.message : String(err);
}

/** Loads referenced PPTX media while charging skipped/unreadable entries to the total budget (#1725). */
export async function loadReferencedMedia(
  bytes: Uint8Array,
  entries: ZipEntryMeta[],
  slides: readonly PptxSlide[],
  budget: ZipReadBudget,
  options?: LoadReferencedMediaOptions,
): Promise<{ media: Map<string, Uint8Array>; warnings: string[] }> {
  const maxEntryBytes = options?.maxEntryBytes ?? ZIP_MAX_ENTRY_BYTES;
  const maxTotalBytes = options?.maxTotalBytes ?? ZIP_MAX_TOTAL_BYTES;
  const referencedMedia = collectPresentationMediaPaths(slides);
  const media = new Map<string, Uint8Array>();
  const warnings: string[] = [];
  for (const path of referencedMedia) {
    const missingLabel = unavailablePictureLabel(path);
    if (missingLabel) {
      warnings.push(`Missing embedded image: ${missingLabel}`);
      continue;
    }
    const entry = findEntry(entries, path);
    if (!entry) continue;
    const beforeRemaining = budget.remainingBytes;
    try {
      const data = await readZipEntryBytes(bytes, entry, { budget, maxBytes: maxEntryBytes });
      media.set(entry.name, data);
      if (entry.name !== path) media.set(path, data);
    } catch (err) {
      const msg = await handleSkippedMediaError(
        err,
        bytes,
        entry,
        budget,
        beforeRemaining,
        maxEntryBytes,
        maxTotalBytes,
      );
      warnings.push(`Skipped media "${path}": ${msg}`);
    }
  }
  warnings.push(
    ...collectOversizedUnreferencedWarnings(entries, referencedMedia),
    ...collectUnrenderableMediaWarnings(
      [...referencedMedia].filter((path) => !unavailablePictureLabel(path)),
      media,
    ),
  );
  return { media, warnings };
}

interface ChartDrawingPart {
  path: string;
  xml: string;
}

/** Finds a chart drawing relative to its chart, not to the slide containing the chart. */
async function readChartDrawingPart(
  chartXml: string,
  chartPath: string,
  entries: ZipEntryMeta[],
  bytes: Uint8Array,
  budget: ZipReadBudget,
): Promise<ChartDrawingPart | undefined> {
  const userShapes = matchTagBlocks(chartXml, "c:userShapes")[0];
  const id = userShapes && getXmlAttr(userShapes.header, "r:id");
  if (!id) return;
  const slash = chartPath.lastIndexOf("/");
  const dir = chartPath.slice(0, slash);
  const relsEntry = findEntry(entries, `${dir}/_rels/${chartPath.slice(slash + 1)}.rels`);
  if (!relsEntry) return;
  const xml = await readZipEntryText(bytes, relsEntry, { budget });
  const rel = matchTagBlocks(xml, "Relationship").find(
    (node) => getXmlAttr(node.header, "Id") === id,
  );
  if (!rel || getXmlAttr(rel.header, "TargetMode")?.toLowerCase() === "external") return;
  if (!getXmlAttr(rel.header, "Type")?.endsWith("/chartUserShapes")) return;
  const path = parsePptxRels(xml, dir).get(id);
  if (!path || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(path)) return;
  const drawing = findEntry(entries, path);
  return drawing
    ? { path: drawing.name, xml: await readZipEntryText(bytes, drawing, { budget }) }
    : undefined;
}

async function chartPictureRelationships(
  drawing: ChartDrawingPart,
  entries: ZipEntryMeta[],
  bytes: Uint8Array,
  budget: ZipReadBudget,
): Promise<Map<string, string> | undefined> {
  const ids = new Set(chartDrawingPictures(drawing.xml));
  if (!ids.size) return;
  const slash = drawing.path.lastIndexOf("/");
  const dir = drawing.path.slice(0, slash);
  const relsEntry = findEntry(entries, `${dir}/_rels/${drawing.path.slice(slash + 1)}.rels`);
  if (!relsEntry) return;
  const relsXml = await readZipEntryText(bytes, relsEntry, { budget });
  const rels = parsePptxRels(relsXml, dir);
  const pictures = new Map<string, string>();
  for (const { header } of matchTagBlocks(relsXml, "Relationship")) {
    const id = getXmlAttr(header, "Id");
    if (!id || !ids.has(id) || !getXmlAttr(header, "Type")?.endsWith("/image")) continue;
    const mode = getXmlAttr(header, "TargetMode")?.toLowerCase();
    if (mode && mode !== "internal") continue;
    const path = rels.get(id);
    if (!path || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(path)) continue;
    const target = findEntry(entries, path);
    if (target) pictures.set(id, target.name);
  }
  return pictures.size ? pictures : undefined;
}

export async function loadPptxCharts(
  entries: ZipEntryMeta[],
  bytes: Uint8Array,
  budget: ZipReadBudget,
): Promise<{ chartMap: Map<string, OoxmlChart>; chartWarnings: string[] }> {
  const chartMap = new Map<string, OoxmlChart>();
  const chartWarnings: string[] = [];
  for (const entry of entries) {
    const lower = entry.name.toLowerCase();
    if (!/^ppt\/charts\/.*\.xml$/.test(lower)) continue;
    const xml = await readZipEntryText(bytes, entry, { budget });
    const chart = parseOoxmlChartXml(xml);
    const drawing = await readChartDrawingPart(xml, entry.name, entries, bytes, budget);
    const pictures = drawing
      ? await chartPictureRelationships(drawing, entries, bytes, budget)
      : undefined;
    const parsed = drawing ? attachChartUserShapes(chart, drawing.xml, pictures) : chart;
    chartWarnings.push(...formatChartWarnings(parsed, entry.name));
    chartMap.set(lower, parsed);
  }
  return { chartMap, chartWarnings };
}

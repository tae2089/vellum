import { VellumError } from "../../errors.js";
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
import { findEntry } from "./pptx-helpers.js";
import type { PptxSlide } from "./pptx-types.js";

const UNRENDERED_AV_RE = /\.(?:mp4|mov|avi|wmv|mkv|webm|m4v|mp3|wav|m4a|ogg|flac)$/i;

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
  for (const s of slides) {
    if (s.backgroundImagePath) referenced.add(s.backgroundImagePath);
    for (const img of s.images) referenced.add(img.mediaPath);
    for (const tb of s.textBoxes) {
      if (tb.fillImagePath) referenced.add(tb.fillImagePath);
    }
  }
  return referenced;
}

export async function loadReferencedMedia(
  bytes: Uint8Array,
  entries: ZipEntryMeta[],
  slides: readonly PptxSlide[],
  budget: ZipReadBudget,
): Promise<{ media: Map<string, Uint8Array>; warnings: string[] }> {
  const referencedMedia = collectPresentationMediaPaths(slides);
  const media = new Map<string, Uint8Array>();
  const warnings: string[] = [];
  for (const path of referencedMedia) {
    const entry = findEntry(entries, path);
    if (!entry) continue;
    try {
      const data = await readZipEntryBytes(bytes, entry, { budget });
      media.set(entry.name, data);
      if (entry.name !== path) media.set(path, data);
    } catch (err) {
      if (err instanceof VellumError && err.code === "OFFICE_FALLBACK_LIMIT") throw err;
      const msg = err instanceof Error ? err.message : String(err);
      warnings.push(`Skipped media "${path}": ${msg}`);
    }
  }
  warnings.push(
    ...collectOversizedUnreferencedWarnings(entries, referencedMedia),
    ...collectUnrenderableMediaWarnings([...referencedMedia], media),
  );
  return { media, warnings };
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
    const parsed = parseOoxmlChartXml(await readZipEntryText(bytes, entry, { budget }));
    for (const w of parsed.warnings ?? []) {
      chartWarnings.push(`Chart skipped (${entry.name}): ${w}`);
    }
    chartMap.set(lower, parsed);
  }
  return { chartMap, chartWarnings };
}

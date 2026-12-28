import { documentWarnings } from "../../document-warnings.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import type { ZipEntryMeta } from "../office-zip.js";
import { collectPptxEmbeddedMedia } from "./pptx-shape/embedded-media.js";
import type { PptxSlide } from "./pptx-types.js";

const effects = ["a:outerShdw", "a:innerShdw", "a:glow", "a:reflection", "a:softEdge"];
export function hasUnsupportedEffects(xml: string) {
  if (!xml.includes("a:effectLst")) return false;
  return matchBalancedTags(xml, ["a:effectLst"]).some(
    (list) => matchBalancedTags(list.body, effects).length > 0,
  );
}

/** Posters remain ordinary pictures; expose only eligible internal media for opt-in playback. */
export function markUnsupportedMedia(
  slide: PptxSlide,
  xml: string,
  relsXml: string,
  rels: ReadonlyMap<string, string>,
  entries: ZipEntryMeta[],
): void {
  if (!/<(?:a:(?:videoFile|audioFile|wavAudioFile|audioCd)|p14:media)\b/.test(xml)) return;
  const { clips, unsupported } = collectPptxEmbeddedMedia(
    xml,
    relsXml,
    rels,
    entries,
    slide.images,
  );
  if (clips.length) slide.embeddedMedia = clips;
  if (unsupported || !clips.length) slide.hasUnsupportedMedia = true;
}

export function appendUnsupportedPptxWarnings(
  warnings: string[],
  slides: readonly PptxSlide[],
): void {
  if (slides.some((slide) => slide.hasUnsupportedEffects))
    warnings.push(documentWarnings.pptxEffects);
  if (slides.some((slide) => slide.hasUnsupportedMedia))
    warnings.push(documentWarnings.pptxUnsupportedMedia);
}

export function appendPptxSummaryWarnings(
  warnings: string[],
  chartWarnings: readonly string[],
  duplicateCount: number,
  hiddenCount: number,
): void {
  warnings.push(...chartWarnings);
  if (hiddenCount > 0) warnings.push(`Skipped ${hiddenCount} hidden slide(s).`);
  if (duplicateCount > 0) warnings.push(`Skipped ${duplicateCount} duplicate slide reference(s).`);
}

const ancestorEffects = new WeakMap<object, boolean>();
export function hasAncestorEffects(part: { xml?: string | null }) {
  const result = ancestorEffects.get(part) ?? hasUnsupportedEffects(part.xml ?? "");
  ancestorEffects.set(part, result);
  return result;
}

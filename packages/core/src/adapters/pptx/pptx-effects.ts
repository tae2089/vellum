import { documentWarnings } from "../../document-warnings.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import type { PptxSlide } from "./pptx-types.js";

const effects = ["a:outerShdw", "a:innerShdw", "a:glow", "a:reflection", "a:softEdge"];
export function hasUnsupportedEffects(xml: string) {
  if (!xml.includes("a:effectLst")) return false;
  return matchBalancedTags(xml, ["a:effectLst"]).some(
    (list) => matchBalancedTags(list.body, effects).length > 0,
  );
}

/** Posters remain ordinary pictures; only report that their playback is not available. */
export function markUnsupportedMedia(slide: PptxSlide, xml: string): void {
  if (/<(?:a:(?:videoFile|audioFile|wavAudioFile|audioCd)|p14:media)\b/.test(xml)) {
    slide.hasUnsupportedMedia = true;
  }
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

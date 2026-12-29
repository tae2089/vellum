import { documentWarnings } from "../../document-warnings.js";
import { matchBalancedTags, visitOfficeTags } from "../office-xml-balance.js";
import type { ZipEntryMeta } from "../office-zip.js";
import { collectPptxEmbeddedMedia } from "./pptx-shape/embedded-media.js";
import { isLineShape } from "./pptx-style-refs.js";
import type { PptxSlide } from "./pptx-types.js";

const neverEffects = ["a:innerShdw", "a:reflection"];
const shadowEffects = ["a:outerShdw"];
const edgeEffects = ["a:glow", "a:softEdge"];

function directEffectListStart(xml: string): number | undefined {
  let depth = 0;
  let found = false;
  let start: number | undefined;
  visitOfficeTags(xml, (tag, _attrs, pos, closing, selfClosing) => {
    if (found) return;
    if (!closing && depth === 0 && (tag === "a:effectLst" || tag === "a:effectDag")) {
      found = true;
      if (tag === "a:effectLst") start = pos;
    }
    if (!selfClosing) depth += closing ? -1 : 1;
  });
  return start;
}

function supportedEffectLists(xml: string): { shadows: Set<number>; edges: Set<number> } {
  const shadows = new Set<number>();
  const edges = new Set<number>();
  for (const shape of matchBalancedTags(xml, ["p:sp", "p:pic"])) {
    if (
      !shape.body.includes("a:outerShdw") &&
      !shape.body.includes("a:glow") &&
      !shape.body.includes("a:softEdge")
    ) {
      continue;
    }
    const properties = matchBalancedTags(shape.body, ["p:spPr"])[0];
    if (!properties || (shape.tag === "p:sp" && isLineShape(shape.body))) continue;
    const start = directEffectListStart(properties.body);
    if (start === undefined) continue;
    const pos = shape.openEnd + properties.openEnd + start;
    edges.add(pos);
    if (shape.tag === "p:sp") shadows.add(pos);
  }
  return { shadows, edges };
}

export function hasUnsupportedEffects(xml: string) {
  if (!xml.includes("a:effectLst")) return false;
  const lists = matchBalancedTags(xml, ["a:effectLst"]);
  if (lists.some((list) => matchBalancedTags(list.body, neverEffects).length > 0)) {
    return true;
  }
  const checkShadow = xml.includes("a:outerShdw");
  const checkEdges = xml.includes("a:glow") || xml.includes("a:softEdge");
  if (!checkShadow && !checkEdges) return false;
  const supported = supportedEffectLists(xml);
  return lists.some(
    (list) =>
      (checkShadow &&
        !supported.shadows.has(list.start) &&
        matchBalancedTags(list.body, shadowEffects).length > 0) ||
      (checkEdges &&
        !supported.edges.has(list.start) &&
        matchBalancedTags(list.body, edgeEffects).length > 0),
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

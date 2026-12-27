import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import {
  createZipReadBudget,
  listZipEntries,
  readZipEntryText,
  type ZipEntryMeta,
  type ZipReadBudget,
} from "../office-zip.js";
import { collectSlidePaths, findEntry, normalizeZipPath } from "./pptx-helpers.js";
import {
  buildHiddenSlidesNotice,
  buildUnverifiedPptxSummary,
  DEFAULT_PLACEHOLDER_PATTERNS,
  formatSpeakerNotesEn,
  formatSpeakerNotesKo,
  type PptxHiddenSlidesNotice,
  type PptxNotesVerificationStatus,
  type PptxShareLocale,
  type PptxSpeakerNotesSummary,
} from "./pptx-share-messages.js";

export type {
  PptxHiddenSlidesNotice,
  PptxNotesVerificationStatus,
  PptxShareLocale,
  PptxSpeakerNotesSummary,
};

const SKIPPED_NOTE_PH_TYPES = new Set(["sldimg", "sldnum", "hdr", "ftr", "dt"]);
const DYNAMIC_FIELD_RE =
  /<a:fld\b[^>]*\btype\s*=\s*(?:"(?:slidenum|datetime\d*)"|'(?:slidenum|datetime\d*)')[^>]*>[\s\S]*?<\/a:fld>/gi;

function stripXmlComments(xml: string): string {
  return xml.replace(/<!--[\s\S]*?-->/g, "");
}

function normalizePlaceholderCandidate(raw: string): string {
  return raw
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.。!！:：]+$/g, "")
    .toLowerCase();
}

function extractShapeNoteText(spBody: string): string {
  const txBody = matchTagBlocks(spBody, "p:txBody")[0]?.body ?? spBody;
  const cleaned = txBody.replace(DYNAMIC_FIELD_RE, "");
  const parts: string[] = [];
  for (const para of matchTagBlocks(cleaned, "a:p")) {
    const line = matchTagBlocks(para.body, "a:t")
      .map((t) => decodeXmlEntities(t.body))
      .join("")
      .trim();
    if (line.length > 0) parts.push(line);
  }
  return parts.join(" ").trim();
}

function isSkippedNotesPlaceholderShape(spBody: string): boolean {
  const ph = matchTagBlocks(spBody, "p:ph")[0];
  if (!ph) return false;
  const phType = getXmlAttr(ph.header, "type")?.trim().toLowerCase() ?? "";
  return SKIPPED_NOTE_PH_TYPES.has(phType);
}

/**
 * Checks whether a `ppt/notesSlides/notesSlide*.xml` payload is structurally valid and
 * contains real speaker-note text (excluding blank notes, slide-number/thumbnail placeholders,
 * and default editor placeholder prompts) (#1128).
 */
export function inspectPptxNotesXml(notesXml: string): "has-notes" | "empty" | "unverified" {
  const cleaned = stripXmlComments(notesXml);
  if (!/<p:notes(?=[\s/>])/.test(cleaned)) return "unverified";
  const hasRootClose = /<\/p:notes>/.test(cleaned) || /<p:notes\b[^>]*\/>/.test(cleaned);
  if (!hasRootClose) return "unverified";

  for (const sp of matchTagBlocks(cleaned, "p:sp")) {
    if (isSkippedNotesPlaceholderShape(sp.body)) continue;
    const text = extractShapeNoteText(sp.body);
    if (!text) continue;
    const normalized = normalizePlaceholderCandidate(text);
    if (normalized.length > 0 && !DEFAULT_PLACEHOLDER_PATTERNS.has(normalized)) {
      return "has-notes";
    }
  }
  return "empty";
}

function isSlideHiddenFromXml(slideXml: string): boolean {
  const sld = matchTagBlocks(slideXml, "p:sld")[0];
  if (!sld) return false;
  const show = getXmlAttr(sld.header, "show")?.toLowerCase();
  return show === "0" || show === "false";
}

function findNotesTargetPaths(relsXml: string): string[] {
  const targets: string[] = [];
  for (const rel of matchTagBlocks(relsXml, "Relationship")) {
    const type = getXmlAttr(rel.header, "Type")?.toLowerCase() ?? "";
    const target = getXmlAttr(rel.header, "Target");
    if (!target) continue;
    if (type.endsWith("/notesslide") || /notesslides\/notesslide\d+\.xml$/i.test(target)) {
      targets.push(normalizeZipPath("ppt/slides", target));
    }
  }
  return targets;
}

/** Formats the pre-share speaker-notes message in Korean or English (#1128). */
export function formatPptxSpeakerNotesMessage(
  summary: PptxSpeakerNotesSummary,
  locale: PptxShareLocale,
): string {
  return locale === "ko" ? summary.messages.ko : summary.messages.en;
}

async function tryReadText(
  bytes: Uint8Array,
  entries: ZipEntryMeta[],
  path: string,
  budget: ZipReadBudget,
): Promise<{ found: boolean; text: string | null; error: boolean }> {
  const entry = findEntry(entries, path);
  if (!entry) return { found: false, text: null, error: false };
  try {
    return { found: true, text: await readZipEntryText(bytes, entry, { budget }), error: false };
  } catch {
    return { found: true, text: null, error: true };
  }
}

async function inspectSlideNotes(
  bytes: Uint8Array,
  entries: ZipEntryMeta[],
  slidePath: string,
  linkedNotesLower: Set<string>,
  budget: ZipReadBudget,
): Promise<"has-notes" | "empty" | "unverified"> {
  const file = slidePath.split("/").pop() ?? "";
  const relsRes = await tryReadText(bytes, entries, `ppt/slides/_rels/${file}.rels`, budget);
  if (relsRes.error) return "unverified";
  if (!relsRes.found || !relsRes.text) return "empty";

  const targets = findNotesTargetPaths(relsRes.text);
  if (targets.length === 0) return "empty";

  let hasNotes = false;
  let sawUnverified = false;
  for (const target of targets) {
    linkedNotesLower.add(target.toLowerCase());
    const noteRes = await tryReadText(bytes, entries, target, budget);
    if (!noteRes.found || noteRes.error || noteRes.text === null) {
      sawUnverified = true;
      continue;
    }
    const state = inspectPptxNotesXml(noteRes.text);
    if (state === "has-notes") hasNotes = true;
    else if (state === "unverified") sawUnverified = true;
  }
  if (sawUnverified) return hasNotes ? "has-notes" : "unverified";
  return hasNotes ? "has-notes" : "empty";
}

async function countUnlinkedNotesParts(
  bytes: Uint8Array,
  entries: ZipEntryMeta[],
  linkedNotesLower: ReadonlySet<string>,
  budget: ZipReadBudget,
): Promise<{ withText: number; unreadable: number }> {
  let withText = 0;
  let unreadable = 0;
  for (const entry of entries) {
    const lower = entry.name.toLowerCase();
    if (!/^ppt\/notesslides\/notesslide\d+\.xml$/i.test(lower) || linkedNotesLower.has(lower)) {
      continue;
    }
    try {
      const state = inspectPptxNotesXml(await readZipEntryText(bytes, entry, { budget }));
      if (state === "has-notes") withText += 1;
      else if (state === "unverified") unreadable += 1;
    } catch {
      unreadable += 1;
    }
  }
  return { withText, unreadable };
}

function finalizeSummary(counts: {
  totalSlideCount: number;
  visibleSlideCount: number;
  hiddenSlideCount: number;
  visibleWithNotes: number;
  hiddenWithNotes: number;
  unverifiedSlideCount: number;
  unlinkedWithText: number;
  unlinkedUnreadable: number;
}): PptxSpeakerNotesSummary {
  const verifiedSlidesWithNotesCount = counts.visibleWithNotes + counts.hiddenWithNotes;
  const isClean = counts.unverifiedSlideCount === 0 && counts.unlinkedUnreadable === 0;
  const allSlidesUnverified =
    !isClean &&
    counts.totalSlideCount > 0 &&
    counts.unverifiedSlideCount >= counts.totalSlideCount &&
    verifiedSlidesWithNotesCount === 0 &&
    counts.unlinkedWithText === 0;
  const status: PptxNotesVerificationStatus = isClean
    ? "verified"
    : allSlidesUnverified
      ? "unverified"
      : "partial";
  const slidesWithNotesCount = isClean ? verifiedSlidesWithNotesCount : null;
  const hasSpeakerNotes =
    verifiedSlidesWithNotesCount > 0 || counts.unlinkedWithText > 0 ? true : isClean ? false : null;
  const payload = {
    status,
    slidesWithNotesCount,
    verifiedSlidesWithNotesCount,
    hiddenSlidesWithNotesCount: isClean ? counts.hiddenWithNotes : null,
    unverifiedSlideCount: counts.unverifiedSlideCount + counts.unlinkedUnreadable,
    unlinkedNotesWithTextCount: counts.unlinkedWithText,
  };
  return {
    status,
    totalSlideCount: counts.totalSlideCount,
    visibleSlideCount: counts.visibleSlideCount,
    hiddenSlideCount: counts.hiddenSlideCount,
    slidesWithNotesCount,
    verifiedSlidesWithNotesCount,
    visibleSlidesWithNotesCount: isClean ? counts.visibleWithNotes : null,
    hiddenSlidesWithNotesCount: isClean ? counts.hiddenWithNotes : null,
    unverifiedSlideCount: payload.unverifiedSlideCount,
    unlinkedNotesWithTextCount: counts.unlinkedWithText,
    hasSpeakerNotes,
    hiddenSlidesNotice: buildHiddenSlidesNotice(counts.hiddenSlideCount),
    messages: {
      ko: formatSpeakerNotesKo(payload),
      en: formatSpeakerNotesEn(payload),
    },
  };
}

function parsePresentationRels(presRelsXml: string): Map<string, string> {
  const presRels = new Map<string, string>();
  for (const rel of matchTagBlocks(presRelsXml, "Relationship")) {
    const id = getXmlAttr(rel.header, "Id");
    const target = getXmlAttr(rel.header, "Target");
    if (id && target) presRels.set(id, normalizeZipPath("ppt", target));
  }
  return presRels;
}

/**
 * Inspects a PPTX copy read-only (never mutating bytes) and counts slides containing real
 * speaker-note text (including hidden slides), separate from hidden-slide notices and without
 * exposing note text or slide titles (#1128).
 */
export async function summarizePptxSpeakerNotes(
  pptxBytes: Uint8Array,
): Promise<PptxSpeakerNotesSummary> {
  let entries: ZipEntryMeta[];
  try {
    entries = listZipEntries(pptxBytes);
  } catch {
    return buildUnverifiedPptxSummary();
  }
  const budget = createZipReadBudget();
  const presRes = await tryReadText(pptxBytes, entries, "ppt/presentation.xml", budget);
  const presRelsRes = await tryReadText(
    pptxBytes,
    entries,
    "ppt/_rels/presentation.xml.rels",
    budget,
  );
  if (presRes.error || presRelsRes.error) return buildUnverifiedPptxSummary();
  const presRels = presRelsRes.text ? parsePresentationRels(presRelsRes.text) : new Map();
  let slidePaths: string[];
  try {
    slidePaths = collectSlidePaths(presRes.text ?? "", presRels, entries);
  } catch {
    return buildUnverifiedPptxSummary();
  }
  const linkedNotesLower = new Set<string>();
  const counts = {
    totalSlideCount: slidePaths.length,
    visibleSlideCount: 0,
    hiddenSlideCount: 0,
    visibleWithNotes: 0,
    hiddenWithNotes: 0,
    unverifiedSlideCount: 0,
    unlinkedWithText: 0,
    unlinkedUnreadable: 0,
  };
  for (const slidePath of slidePaths) {
    const slideRes = await tryReadText(pptxBytes, entries, slidePath, budget);
    if (!slideRes.found || slideRes.error || slideRes.text === null) {
      counts.unverifiedSlideCount += 1;
      continue;
    }
    const hidden = isSlideHiddenFromXml(slideRes.text);
    if (hidden) counts.hiddenSlideCount += 1;
    else counts.visibleSlideCount += 1;
    const noteState = await inspectSlideNotes(
      pptxBytes,
      entries,
      slidePath,
      linkedNotesLower,
      budget,
    );
    if (noteState === "unverified") counts.unverifiedSlideCount += 1;
    else if (noteState === "has-notes") {
      if (hidden) counts.hiddenWithNotes += 1;
      else counts.visibleWithNotes += 1;
    }
  }
  const unlinked = await countUnlinkedNotesParts(pptxBytes, entries, linkedNotesLower, budget);
  counts.unlinkedWithText = unlinked.withText;
  counts.unlinkedUnreadable = unlinked.unreadable;
  return finalizeSummary(counts);
}

import { createZipReadBudget, listZipEntries, readZipEntryBytes } from "../office-zip.js";
import { parseDocxComments, parseDocxTrackedChanges } from "./docx-review.js";
import { findAllChangeSpans } from "./docx-review-xml.js";

const utf8Decoder = new TextDecoder("utf-8");

export type DocxShareLocale = "ko" | "en";
export type DocxReviewVerificationStatus = "verified" | "unverified";

export interface DocxTrackedChangesSummary {
  status: DocxReviewVerificationStatus;
  /** Remaining tracked change count, or `null` when unverified (never disguised as `0`). */
  total: number | null;
  insertions: number | null;
  deletions: number | null;
}

export interface DocxCommentsSummary {
  status: DocxReviewVerificationStatus;
  /** Remaining comment count, or `null` when unverified (never disguised as `0`). */
  total: number | null;
  resolved: number | null;
  unresolved: number | null;
}

export interface DocxReviewInspectionScope {
  inspectedParts: string[];
  supportedElements: string[];
  uninspectedParts: string[];
  hasUninspectedParts: boolean;
}

export interface DocxShareReviewSummary {
  trackedChanges: DocxTrackedChangesSummary;
  comments: DocxCommentsSummary;
  /** `true` if any verified count > 0, `false` if both verified and 0, `null` when incomplete. */
  hasRemainingItems: boolean | null;
  inspectionScope: DocxReviewInspectionScope;
  messages: {
    ko: string;
    en: string;
  };
}

export interface DocxReviewXmlInput {
  documentXml: string | null;
  commentsXml: string | null;
  documentRelsXml?: string | null;
  contentTypesXml?: string | null;
  archiveEntries?: readonly string[];
  documentReadError?: boolean;
  commentsReadError?: boolean;
}

const SUPPORTED_ELEMENTS = ["w:ins", "w:del", "w:comment"] as const;
const AUX_PART_RE =
  /^word\/(?:header\d*|footer\d*|footnotes|endnotes|commentsExtended|commentsIds|commentsExtensible|people)\.xml$/i;

function stripXmlComments(xml: string): string {
  return xml.replace(/<!--[\s\S]*?-->/g, "");
}

function unverifiedTrackedChanges(): DocxTrackedChangesSummary {
  return { status: "unverified", total: null, insertions: null, deletions: null };
}

function unverifiedComments(): DocxCommentsSummary {
  return { status: "unverified", total: null, resolved: null, unresolved: null };
}

function hasMalformedChangeTags(documentXml: string): boolean {
  const cleaned = stripXmlComments(documentXml);
  const openMatches = cleaned.match(/<w:(?:ins|del)(?=[\s/>])/g);
  const openCount = openMatches ? openMatches.length : 0;
  if (openCount === 0) return false;
  return findAllChangeSpans(cleaned).length !== openCount;
}

function hasBalancedCommentNodes(cleaned: string): boolean {
  const openRe = /<w:comment(?=[\s/>])/g;
  const openMatches = cleaned.match(openRe);
  const openCount = openMatches ? openMatches.length : 0;
  const selfClosingCount = (cleaned.match(/<w:comment\b[^>]*\/>/g) ?? []).length;
  const closeCount = (cleaned.match(/<\/w:comment>/g) ?? []).length;
  if (openCount !== selfClosingCount + closeCount) return false;
  const parsedCount = parseDocxComments(cleaned).length;
  return parsedCount + selfClosingCount === openCount && selfClosingCount === 0;
}

function hasValidCommentsRoot(cleaned: string): boolean {
  const hasRootOpen = /<w:comments(?=[\s/>])/.test(cleaned);
  if (!hasRootOpen) return false;
  const hasSelfClosingRoot = /<w:comments\b[^>]*\/>/.test(cleaned);
  const hasClosingRoot = /<\/w:comments>/.test(cleaned);
  return hasSelfClosingRoot || hasClosingRoot;
}

function documentReferencesComments(input: DocxReviewXmlInput): boolean {
  const docClean = input.documentXml ? stripXmlComments(input.documentXml) : "";
  if (/<w:comment(?:Reference|RangeStart|RangeEnd)(?=[\s/>])/.test(docClean)) return true;
  const relsClean = input.documentRelsXml ? stripXmlComments(input.documentRelsXml) : "";
  if (/relationships\/comments\b/i.test(relsClean)) return true;
  const ctClean = input.contentTypesXml ? stripXmlComments(input.contentTypesXml) : "";
  return /\/word\/comments\.xml\b/i.test(ctClean);
}

function collectUninspectedParts(archiveEntries: readonly string[] | undefined): string[] {
  if (!archiveEntries) return [];
  const parts = new Set<string>();
  for (const name of archiveEntries) {
    const normalized = name.replace(/^\/+/, "");
    if (AUX_PART_RE.test(normalized)) parts.add(normalized);
  }
  return [...parts].sort();
}

function inspectTrackedChanges(
  input: DocxReviewXmlInput,
  inspectedParts: string[],
): DocxTrackedChangesSummary {
  if (input.documentReadError || input.documentXml === null) {
    return unverifiedTrackedChanges();
  }
  const cleaned = stripXmlComments(input.documentXml);
  if (!/<w:document(?=[\s/>])/.test(cleaned) || !/<\/w:document>/.test(cleaned)) {
    return unverifiedTrackedChanges();
  }
  if (hasMalformedChangeTags(cleaned)) {
    return unverifiedTrackedChanges();
  }
  inspectedParts.push("word/document.xml");
  const changes = parseDocxTrackedChanges(cleaned);
  let insertions = 0;
  let deletions = 0;
  for (const change of changes) {
    if (change.type === "delete") deletions += 1;
    else insertions += 1;
  }
  return {
    status: "verified",
    total: insertions + deletions,
    insertions,
    deletions,
  };
}

function inspectComments(input: DocxReviewXmlInput, inspectedParts: string[]): DocxCommentsSummary {
  if (input.commentsReadError) return unverifiedComments();
  if (input.commentsXml === null) {
    if (documentReferencesComments(input)) return unverifiedComments();
    return { status: "verified", total: 0, resolved: 0, unresolved: 0 };
  }
  const cleaned = stripXmlComments(input.commentsXml);
  if (!hasValidCommentsRoot(cleaned) || !hasBalancedCommentNodes(cleaned)) {
    return unverifiedComments();
  }
  inspectedParts.push("word/comments.xml");
  const comments = parseDocxComments(cleaned);
  let resolved = 0;
  let unresolved = 0;
  for (const comment of comments) {
    if (comment.resolved) resolved += 1;
    else unresolved += 1;
  }
  return {
    status: "verified",
    total: resolved + unresolved,
    resolved,
    unresolved,
  };
}

function resolveHasRemaining(
  trackedChanges: DocxTrackedChangesSummary,
  comments: DocxCommentsSummary,
): boolean | null {
  if ((trackedChanges.total ?? 0) > 0 || (comments.total ?? 0) > 0) return true;
  if (trackedChanges.status === "verified" && comments.status === "verified") return false;
  return null;
}

function formatKoMessage(
  trackedChanges: DocxTrackedChangesSummary,
  comments: DocxCommentsSummary,
  scope: DocxReviewInspectionScope,
): string {
  const tcText =
    trackedChanges.status === "verified"
      ? `변경 추적 ${trackedChanges.total}건(삽입 ${trackedChanges.insertions}, 삭제 ${trackedChanges.deletions})`
      : "변경 추적 확인 불가";
  const cmText =
    comments.status === "verified"
      ? `댓글 ${comments.total}건(미해결 ${comments.unresolved}, 해결 ${comments.resolved})`
      : "댓글 확인 불가";
  const scopeText =
    scope.inspectedParts.length > 0
      ? `검사 범위: ${scope.inspectedParts.join(", ")} (${scope.supportedElements.join(", ")})`
      : `검사 범위: 지원 요소 ${scope.supportedElements.join(", ")} 확인 불가`;
  const uninspectedText = scope.hasUninspectedParts
    ? ` / 미검사 파트 ${scope.uninspectedParts.length}개`
    : "";
  return `DOCX 공유 전 검토 요약: ${tcText}, ${cmText}. ${scopeText}${uninspectedText}. 원문·작성자 미포함.`;
}

function formatEnMessage(
  trackedChanges: DocxTrackedChangesSummary,
  comments: DocxCommentsSummary,
  scope: DocxReviewInspectionScope,
): string {
  const tcText =
    trackedChanges.status === "verified"
      ? `${trackedChanges.total} tracked change(s) (${trackedChanges.insertions} insert, ${trackedChanges.deletions} delete)`
      : "tracked changes unverified";
  const cmText =
    comments.status === "verified"
      ? `${comments.total} comment(s) (${comments.unresolved} unresolved, ${comments.resolved} resolved)`
      : "comments unverified";
  const scopeText =
    scope.inspectedParts.length > 0
      ? `Scope: ${scope.inspectedParts.join(", ")} (${scope.supportedElements.join(", ")})`
      : `Scope: unable to inspect ${scope.supportedElements.join(", ")}`;
  const uninspectedText = scope.hasUninspectedParts
    ? ` / ${scope.uninspectedParts.length} uninspected part(s)`
    : "";
  return `DOCX pre-share review summary: ${tcText}, ${cmText}. ${scopeText}${uninspectedText}. Text and authors omitted.`;
}

/** Formats a privacy-safe pre-share DOCX review summary message in Korean or English (#1127). */
export function formatDocxShareReviewMessage(
  summary: DocxShareReviewSummary,
  locale: DocxShareLocale,
): string {
  return locale === "ko" ? summary.messages.ko : summary.messages.en;
}

/**
 * Computes a read-only, privacy-safe summary of remaining tracked changes and comments
 * from extracted DOCX XML strings without exposing authors, dates, body text, or comment text (#1127).
 */
export function summarizeDocxReviewXml(input: DocxReviewXmlInput): DocxShareReviewSummary {
  const inspectedParts: string[] = [];
  const trackedChanges = inspectTrackedChanges(input, inspectedParts);
  const comments = inspectComments(input, inspectedParts);
  const uninspectedParts = collectUninspectedParts(input.archiveEntries);
  const inspectionScope: DocxReviewInspectionScope = {
    inspectedParts,
    supportedElements: [...SUPPORTED_ELEMENTS],
    uninspectedParts,
    hasUninspectedParts: uninspectedParts.length > 0,
  };
  return {
    trackedChanges,
    comments,
    hasRemainingItems: resolveHasRemaining(trackedChanges, comments),
    inspectionScope,
    messages: {
      ko: formatKoMessage(trackedChanges, comments, inspectionScope),
      en: formatEnMessage(trackedChanges, comments, inspectionScope),
    },
  };
}

function buildUnverifiedSummary(archiveEntries: readonly string[] = []): DocxShareReviewSummary {
  return summarizeDocxReviewXml({
    documentXml: null,
    commentsXml: null,
    archiveEntries,
    documentReadError: true,
    commentsReadError: true,
  });
}

async function tryReadEntryText(
  bytes: Uint8Array,
  entries: ReturnType<typeof listZipEntries>,
  target: string,
  budget: ReturnType<typeof createZipReadBudget>,
): Promise<{ found: boolean; text: string | null; error: boolean }> {
  const lower = target.toLowerCase();
  const entry = entries.find((e) => e.name.toLowerCase() === lower);
  if (!entry) return { found: false, text: null, error: false };
  try {
    const raw = await readZipEntryBytes(bytes, entry, { budget });
    return { found: true, text: utf8Decoder.decode(raw), error: false };
  } catch {
    return { found: true, text: null, error: true };
  }
}

/**
 * Inspects a DOCX copy read-only (never mutating bytes, never accepting/rejecting/deleting)
 * and reports tracked-change and comment counts without authors or raw text (#1127).
 */
export async function summarizeDocxShareReview(
  docxBytes: Uint8Array,
): Promise<DocxShareReviewSummary> {
  let entries: ReturnType<typeof listZipEntries>;
  try {
    entries = listZipEntries(docxBytes);
  } catch {
    return buildUnverifiedSummary();
  }
  const budget = createZipReadBudget();
  const [docRes, commentsRes, relsRes, ctRes] = await Promise.all([
    tryReadEntryText(docxBytes, entries, "word/document.xml", budget),
    tryReadEntryText(docxBytes, entries, "word/comments.xml", budget),
    tryReadEntryText(docxBytes, entries, "word/_rels/document.xml.rels", budget),
    tryReadEntryText(docxBytes, entries, "[Content_Types].xml", budget),
  ]);
  const documentReadError = !docRes.found || docRes.error;
  const commentsReadError =
    commentsRes.error || (!commentsRes.found && (relsRes.error || ctRes.error));
  return summarizeDocxReviewXml({
    documentXml: docRes.text,
    commentsXml: commentsRes.text,
    documentRelsXml: relsRes.text,
    contentTypesXml: ctRes.text,
    archiveEntries: entries.map((e) => e.name),
    documentReadError,
    commentsReadError,
  });
}

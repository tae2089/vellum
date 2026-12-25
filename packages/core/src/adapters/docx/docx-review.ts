import { createZipReadBudget, listZipEntries, readZipEntryBytes } from "../office-zip.js";
import {
  ensureDocxCommentsRegistered,
  findAllChangeSpans,
  findTopLevelChangeSpans,
  type RawChangeSpan,
} from "./docx-review-xml.js";
import { buildStoredZip, type StoredZipFile } from "./docx-serializer.js";
import { decodeXml, escapeXml } from "./docx-xml-utils.js";

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8");

export type DocxChangeType = "insert" | "delete";
export type DocxChangeStatus = "pending" | "accepted" | "rejected";
export type DocxChangeDecision = "accept" | "reject";

export interface DocxTrackedChange {
  id: string;
  type: DocxChangeType;
  author: string;
  date: string;
  text: string;
  status: DocxChangeStatus;
}

export interface DocxComment {
  id: string;
  author: string;
  date: string;
  text: string;
  initials?: string;
  resolved?: boolean;
}

export interface DocxReviewUpdates {
  documentXml?: string;
  commentsXml?: string;
}

function readAttr(attrs: string, name: string): string {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  const match = re.exec(attrs);
  return decodeXml(match?.[1] ?? match?.[2] ?? "");
}

function extractTagText(xml: string, tagName: string): string {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, "g");
  const parts: string[] = [];
  let match = re.exec(xml);
  while (match !== null) {
    parts.push(decodeXml(match[1] ?? ""));
    match = re.exec(xml);
  }
  return parts.join("");
}

function convertDelTextToText(innerXml: string): string {
  return innerXml.replace(/<w:delText(\s[^>]*)?>/g, "<w:t$1>").replace(/<\/w:delText>/g, "</w:t>");
}

/**
 * Parses `<w:ins>` and `<w:del>` tracked changes from `word/document.xml`,
 * handling self-closing paragraph-mark marks (#794) and nested changes (#828).
 */
export function parseDocxTrackedChanges(documentXml: string): DocxTrackedChange[] {
  const spans = findAllChangeSpans(documentXml);
  return spans.map((span) => {
    const type: DocxChangeType = span.tag === "del" ? "delete" : "insert";
    const inner = span.selfClosing ? "" : documentXml.slice(span.openEnd, span.closeStart);
    const text = span.selfClosing
      ? ""
      : type === "delete"
        ? extractTagText(inner, "w:delText") || extractTagText(inner, "w:t")
        : extractTagText(inner, "w:t");
    return {
      id: readAttr(span.attrs, "w:id"),
      type,
      author: readAttr(span.attrs, "w:author"),
      date: readAttr(span.attrs, "w:date"),
      text,
      status: "pending",
    };
  });
}

function resolveChangeReplacement(
  type: DocxChangeType,
  inner: string,
  decision: DocxChangeDecision,
): string {
  if (type === "insert") {
    return decision === "accept" ? inner : "";
  }
  return decision === "accept" ? "" : convertDelTextToText(inner);
}

function transformTrackedChanges(
  xml: string,
  decide: (span: RawChangeSpan) => DocxChangeDecision | null,
): string {
  const spans = findTopLevelChangeSpans(xml);
  if (spans.length === 0) return xml;
  const out: string[] = [];
  let cursor = 0;
  for (const span of spans) {
    out.push(xml.slice(cursor, span.start));
    const inner = span.selfClosing ? "" : xml.slice(span.openEnd, span.closeStart);
    const transformedInner = span.selfClosing ? "" : transformTrackedChanges(inner, decide);
    const decision = decide(span);
    if (decision !== null) {
      if (span.selfClosing) {
        out.push("");
      } else {
        const type: DocxChangeType = span.tag === "del" ? "delete" : "insert";
        out.push(resolveChangeReplacement(type, transformedInner, decision));
      }
    } else if (span.selfClosing) {
      out.push(xml.slice(span.start, span.end));
    } else {
      out.push(xml.slice(span.start, span.openEnd), transformedInner, `</w:${span.tag}>`);
    }
    cursor = span.end;
  }
  out.push(xml.slice(cursor));
  return out.join("");
}

/** Accepts or rejects a single tracked change identified by `w:id` in `word/document.xml` (#794, #828). */
export function applyTrackedChangeDecision(
  documentXml: string,
  changeId: string,
  decision: DocxChangeDecision,
): string {
  return transformTrackedChanges(documentXml, (span) =>
    readAttr(span.attrs, "w:id") === changeId ? decision : null,
  );
}

/** Accepts all `<w:ins>` and `<w:del>` tracked changes including nested ones (#794, #828). */
export function acceptAllTrackedChanges(documentXml: string): string {
  return transformTrackedChanges(documentXml, () => "accept");
}

/** Rejects all `<w:ins>` and `<w:del>` tracked changes including nested ones (#794, #828). */
export function rejectAllTrackedChanges(documentXml: string): string {
  return transformTrackedChanges(documentXml, () => "reject");
}

const COMMENT_RE = /<w:comment(\s[^>]*)>([\s\S]*?)<\/w:comment>/g;

/** Parses Word `<w:comment>` entries from `word/comments.xml`. */
export function parseDocxComments(commentsXml: string): DocxComment[] {
  const comments: DocxComment[] = [];
  COMMENT_RE.lastIndex = 0;
  let match = COMMENT_RE.exec(commentsXml);
  while (match !== null) {
    const attrs = match[1] ?? "";
    const inner = match[2] ?? "";
    const initials = readAttr(attrs, "w:initials");
    const done = readAttr(attrs, "w:done");
    comments.push({
      id: readAttr(attrs, "w:id"),
      author: readAttr(attrs, "w:author"),
      date: readAttr(attrs, "w:date"),
      text: extractTagText(inner, "w:t"),
      ...(initials ? { initials } : {}),
      ...(done === "1" || done === "true" ? { resolved: true } : {}),
    });
    match = COMMENT_RE.exec(commentsXml);
  }
  return comments;
}

const EMPTY_COMMENTS_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"></w:comments>';

function nextCommentId(existing: readonly DocxComment[]): string {
  let maxId = -1;
  for (const c of existing) {
    const n = Number.parseInt(c.id, 10);
    if (Number.isFinite(n) && n > maxId) maxId = n;
  }
  return String(maxId + 1);
}

/** Appends a new `<w:comment>` entry safely handling self-closing `<w:comments/>` and `$` text (#929, #940). */
export function addDocxComment(
  commentsXml: string | null,
  input: Omit<DocxComment, "id"> & { id?: string },
): { xml: string; comment: DocxComment } {
  const baseXml = commentsXml && commentsXml.trim().length > 0 ? commentsXml : EMPTY_COMMENTS_XML;
  const existing = parseDocxComments(baseXml);
  const id = input.id ?? nextCommentId(existing);
  const comment: DocxComment = {
    id,
    author: input.author,
    date: input.date,
    text: input.text,
    ...(input.initials ? { initials: input.initials } : {}),
    ...(input.resolved !== undefined ? { resolved: input.resolved } : {}),
  };
  const initialsAttr = comment.initials ? ` w:initials="${escapeXml(comment.initials)}"` : "";
  const doneAttr = comment.resolved ? ' w:done="1"' : "";
  const node =
    `<w:comment w:id="${escapeXml(comment.id)}" w:author="${escapeXml(comment.author)}"` +
    ` w:date="${escapeXml(comment.date)}"${initialsAttr}${doneAttr}>` +
    `<w:p><w:r><w:t xml:space="preserve">${escapeXml(comment.text)}</w:t></w:r></w:p>` +
    "</w:comment>";
  const closeIdx = baseXml.lastIndexOf("</w:comments>");
  if (closeIdx >= 0) {
    return {
      xml: `${baseXml.slice(0, closeIdx)}${node}${baseXml.slice(closeIdx)}`,
      comment,
    };
  }
  const selfMatch = /<w:comments([^>]*)\/>/.exec(baseXml);
  if (selfMatch && selfMatch.index !== undefined) {
    const attrs = selfMatch[1] ?? "";
    const replaced = `<w:comments${attrs}>${node}</w:comments>`;
    return {
      xml:
        baseXml.slice(0, selfMatch.index) +
        replaced +
        baseXml.slice(selfMatch.index + selfMatch[0].length),
      comment,
    };
  }
  return { xml: baseXml, comment };
}

/**
 * Repackages an existing `.docx` ZIP archive replacing `word/document.xml` and/or
 * `word/comments.xml`, registering OOXML content types, relationships, and body anchors (#828).
 */
export async function repackageDocxReview(
  docxBytes: Uint8Array,
  updates: DocxReviewUpdates,
): Promise<Uint8Array> {
  const entries = listZipEntries(docxBytes);
  const budget = createZipReadBudget();
  const rebuilt: StoredZipFile[] = [];
  let wroteComments = false;

  for (const entry of entries) {
    if (entry.name === "word/document.xml" && updates.documentXml !== undefined) {
      rebuilt.push({ name: entry.name, data: utf8Encoder.encode(updates.documentXml) });
      continue;
    }
    if (entry.name === "word/comments.xml" && updates.commentsXml !== undefined) {
      rebuilt.push({ name: entry.name, data: utf8Encoder.encode(updates.commentsXml) });
      wroteComments = true;
      continue;
    }
    const raw = await readZipEntryBytes(docxBytes, entry, { budget });
    rebuilt.push({ name: entry.name, data: raw });
  }

  if (updates.commentsXml !== undefined) {
    if (!wroteComments) {
      rebuilt.push({ name: "word/comments.xml", data: utf8Encoder.encode(updates.commentsXml) });
    }
    const commentIds = parseDocxComments(updates.commentsXml).map((c) => c.id);
    ensureDocxCommentsRegistered(rebuilt, commentIds);
  }
  return buildStoredZip(rebuilt);
}

/** Reads `word/document.xml` and optional `word/comments.xml` from a `.docx` archive. */
export async function readDocxReviewXml(
  docxBytes: Uint8Array,
): Promise<{ documentXml: string; commentsXml: string | null }> {
  const entries = listZipEntries(docxBytes);
  const budget = createZipReadBudget();
  let documentXml = "";
  let commentsXml: string | null = null;
  for (const entry of entries) {
    if (entry.name === "word/document.xml") {
      documentXml = utf8Decoder.decode(await readZipEntryBytes(docxBytes, entry, { budget }));
    } else if (entry.name === "word/comments.xml") {
      commentsXml = utf8Decoder.decode(await readZipEntryBytes(docxBytes, entry, { budget }));
    }
  }
  return { documentXml, commentsXml };
}

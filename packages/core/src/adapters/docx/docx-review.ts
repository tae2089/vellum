import { createZipReadBudget, listZipEntries, readZipEntryBytes } from "../office-zip.js";
import { buildStoredZip, type StoredZipFile } from "./docx-serializer.js";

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

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function decodeXml(value: string): string {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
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

const CHANGE_RE = /<w:(ins|del)(\s[^>]*)>([\s\S]*?)<\/w:\1>/g;

/** Parses `<w:ins>` and `<w:del>` tracked change elements from `word/document.xml`. */
export function parseDocxTrackedChanges(documentXml: string): DocxTrackedChange[] {
  const changes: DocxTrackedChange[] = [];
  CHANGE_RE.lastIndex = 0;
  let match = CHANGE_RE.exec(documentXml);
  while (match !== null) {
    const tag = match[1] === "del" ? "delete" : "insert";
    const attrs = match[2] ?? "";
    const inner = match[3] ?? "";
    const text =
      tag === "delete" ? extractTagText(inner, "w:delText") : extractTagText(inner, "w:t");
    changes.push({
      id: readAttr(attrs, "w:id"),
      type: tag,
      author: readAttr(attrs, "w:author"),
      date: readAttr(attrs, "w:date"),
      text: text || extractTagText(inner, "w:t"),
      status: "pending",
    });
    match = CHANGE_RE.exec(documentXml);
  }
  return changes;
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

/** Accepts or rejects a single tracked change identified by `w:id` in `word/document.xml`. */
export function applyTrackedChangeDecision(
  documentXml: string,
  changeId: string,
  decision: DocxChangeDecision,
): string {
  CHANGE_RE.lastIndex = 0;
  return documentXml.replace(CHANGE_RE, (full, tag: string, attrs: string, inner: string) => {
    if (readAttr(attrs, "w:id") !== changeId) return full;
    const type: DocxChangeType = tag === "del" ? "delete" : "insert";
    return resolveChangeReplacement(type, inner, decision);
  });
}

/** Accepts all `<w:ins>` and `<w:del>` tracked changes in `word/document.xml`. */
export function acceptAllTrackedChanges(documentXml: string): string {
  CHANGE_RE.lastIndex = 0;
  return documentXml.replace(CHANGE_RE, (_full, tag: string, _attrs: string, inner: string) =>
    resolveChangeReplacement(tag === "del" ? "delete" : "insert", inner, "accept"),
  );
}

/** Rejects all `<w:ins>` and `<w:del>` tracked changes in `word/document.xml`. */
export function rejectAllTrackedChanges(documentXml: string): string {
  CHANGE_RE.lastIndex = 0;
  return documentXml.replace(CHANGE_RE, (_full, tag: string, _attrs: string, inner: string) =>
    resolveChangeReplacement(tag === "del" ? "delete" : "insert", inner, "reject"),
  );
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

/** Appends a new `<w:comment>` entry into `word/comments.xml` (initializing it if absent). */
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
  const xml =
    closeIdx >= 0
      ? `${baseXml.slice(0, closeIdx)}${node}${baseXml.slice(closeIdx)}`
      : baseXml.replace(/<w:comments([^>]*)\/>/, `<w:comments$1>${node}</w:comments>`);
  return { xml, comment };
}

/**
 * Repackages an existing `.docx` ZIP archive replacing `word/document.xml` and/or
 * `word/comments.xml` (adding `word/comments.xml` if it was not present before).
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

  if (updates.commentsXml !== undefined && !wroteComments) {
    rebuilt.push({ name: "word/comments.xml", data: utf8Encoder.encode(updates.commentsXml) });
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

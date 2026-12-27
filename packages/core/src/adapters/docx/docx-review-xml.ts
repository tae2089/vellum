import { assertOfficeXmlDepth } from "../office-limits.js";
import { type BalancedTagMatch, matchBalancedTags } from "../office-xml-balance.js";
import type { StoredZipFile } from "./docx-serializer.js";

const COMMENTS_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml";
const COMMENTS_REL_TYPE =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments";

const utf8Enc = new TextEncoder();
const utf8Dec = new TextDecoder("utf-8");

export type RawChangeTag = "ins" | "del" | "moveFrom" | "moveTo";

export interface RawChangeSpan {
  start: number;
  end: number;
  openEnd: number;
  closeStart: number;
  tag: RawChangeTag;
  attrs: string;
  selfClosing: boolean;
}

function findOpenTagClose(xml: string, from: number): { end: number; selfClosing: boolean } | null {
  let quote = "";
  for (let i = from; i < xml.length; i++) {
    const ch = xml[i] ?? "";
    if (quote) {
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === ">") return { end: i + 1, selfClosing: xml[i - 1] === "/" };
  }
  return null;
}

function isBoundary(ch: string | undefined): boolean {
  return !ch || ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === ">" || ch === "/";
}

function findChangeMatchClose(xml: string, tag: RawChangeTag, from: number): number | null {
  const openTok = `<w:${tag}`;
  const closeTok = `</w:${tag}>`;
  let depth = 1;
  let pos = from;
  while (pos < xml.length && depth > 0) {
    const nextOpen = xml.indexOf(openTok, pos);
    const nextClose = xml.indexOf(closeTok, pos);
    if (nextClose < 0) return null;
    if (nextOpen >= 0 && nextOpen < nextClose) {
      if (!isBoundary(xml[nextOpen + openTok.length])) {
        pos = nextOpen + openTok.length;
        continue;
      }
      const hdr = findOpenTagClose(xml, nextOpen + openTok.length);
      if (!hdr) return null;
      if (!hdr.selfClosing) {
        depth += 1;
        assertOfficeXmlDepth(depth);
      }
      pos = hdr.end;
      continue;
    }
    depth -= 1;
    if (depth === 0) return nextClose;
    pos = nextClose + closeTok.length;
  }
  return null;
}

/**
 * Finds the next balanced `<w:ins>` or `<w:del>` element (handling self-closing
 * paragraph-mark insertions without swallowing following body text, #794).
 */
export function findNextChangeSpan(xml: string, from: number): RawChangeSpan | null {
  const re = /<w:(ins|del|moveFrom|moveTo)(?=[\s/>])/g;
  re.lastIndex = from;
  const m = re.exec(xml);
  if (!m || m.index === undefined) return null;
  const tag = (
    m[1] === "del" || m[1] === "moveFrom" || m[1] === "moveTo" ? m[1] : "ins"
  ) as RawChangeTag;
  const openIdx = m.index;
  const afterName = openIdx + m[0].length;
  const hdr = findOpenTagClose(xml, afterName);
  if (!hdr) return null;
  const attrs = xml.slice(afterName, hdr.selfClosing ? hdr.end - 2 : hdr.end - 1);
  if (hdr.selfClosing) {
    return {
      start: openIdx,
      end: hdr.end,
      openEnd: hdr.end,
      closeStart: hdr.end,
      tag,
      attrs,
      selfClosing: true,
    };
  }
  const closeStart = findChangeMatchClose(xml, tag, hdr.end);
  if (closeStart === null) return null;
  const closeLen = `</w:${tag}>`.length;
  return {
    start: openIdx,
    end: closeStart + closeLen,
    openEnd: hdr.end,
    closeStart,
    tag,
    attrs,
    selfClosing: false,
  };
}

function toChangeSpan(m: BalancedTagMatch): RawChangeSpan {
  const tag = m.tag === "w:del" ? "del" : "ins";
  return {
    start: m.start,
    end: m.end,
    openEnd: m.openEnd,
    closeStart: m.closeStart,
    tag,
    attrs: m.attrs,
    selfClosing: m.selfClosing,
  };
}

/** Collects all top-level tracked change spans in a single O(n) pass (#1289). */
export function findTopLevelChangeSpans(xml: string): RawChangeSpan[] {
  return matchBalancedTags(xml, ["w:ins", "w:del"]).map(toChangeSpan);
}

/** Collects all tracked change spans recursively, including nested `<w:del>` inside `<w:ins>` (#828, #1289). */
export function findAllChangeSpans(xml: string): RawChangeSpan[] {
  const out: RawChangeSpan[] = [];
  const walk = (base: number, slice: string, depth: number) => {
    assertOfficeXmlDepth(depth);
    for (const m of matchBalancedTags(slice, ["w:ins", "w:del"])) {
      const next = toChangeSpan(m);
      out.push({
        ...next,
        start: base + next.start,
        end: base + next.end,
        openEnd: base + next.openEnd,
        closeStart: base + next.closeStart,
      });
      if (!next.selfClosing) {
        walk(base + next.openEnd, slice.slice(next.openEnd, next.closeStart), depth + 1);
      }
    }
  };
  walk(0, xml, 1);
  return out;
}

function registerCommentsContentType(files: StoredZipFile[]): void {
  const idx = files.findIndex((f) => f.name === "[Content_Types].xml");
  if (idx < 0 || !files[idx]) return;
  const xml = utf8Dec.decode(files[idx].data);
  if (xml.includes('/word/comments.xml"')) return;
  const override = `<Override PartName="/word/comments.xml" ContentType="${COMMENTS_CONTENT_TYPE}"/>`;
  const closeIdx = xml.lastIndexOf("</Types>");
  const next =
    closeIdx >= 0
      ? `${xml.slice(0, closeIdx)}${override}${xml.slice(closeIdx)}`
      : xml.replace(
          /<Types([^>]*)\/>/,
          (_m, attrs: string) => `<Types${attrs}>${override}</Types>`,
        );
  files[idx] = { name: "[Content_Types].xml", data: utf8Enc.encode(next) };
}

function nextRelId(relsXml: string): string {
  let maxId = 0;
  for (const m of relsXml.matchAll(/Id="rId(\d+)"/g)) {
    const n = Number.parseInt(m[1] ?? "0", 10);
    if (Number.isFinite(n) && n > maxId) maxId = n;
  }
  return `rId${maxId + 1}`;
}

function registerCommentsRelationship(files: StoredZipFile[]): void {
  const idx = files.findIndex((f) => f.name === "word/_rels/document.xml.rels");
  if (idx < 0 || !files[idx]) {
    const newRels =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      `<Relationship Id="rId1" Type="${COMMENTS_REL_TYPE}" Target="comments.xml"/></Relationships>`;
    files.push({ name: "word/_rels/document.xml.rels", data: utf8Enc.encode(newRels) });
    return;
  }
  const xml = utf8Dec.decode(files[idx].data);
  if (xml.includes("relationships/comments")) return;
  const rel = `<Relationship Id="${nextRelId(xml)}" Type="${COMMENTS_REL_TYPE}" Target="comments.xml"/>`;
  const closeIdx = xml.lastIndexOf("</Relationships>");
  const next =
    closeIdx >= 0
      ? `${xml.slice(0, closeIdx)}${rel}${xml.slice(closeIdx)}`
      : xml.replace(
          /<Relationships([^>]*)\/>/,
          (_m, attrs: string) => `<Relationships${attrs}>${rel}</Relationships>`,
        );
  files[idx] = { name: "word/_rels/document.xml.rels", data: utf8Enc.encode(next) };
}

function ensureCommentAnchorsInDocument(
  files: StoredZipFile[],
  commentIds: readonly string[],
): void {
  if (commentIds.length === 0) return;
  const idx = files.findIndex((f) => f.name === "word/document.xml");
  if (idx < 0 || !files[idx]) return;
  let xml = utf8Dec.decode(files[idx].data);
  const missing = commentIds.filter((id) => !xml.includes(`commentReference w:id="${id}"`));
  if (missing.length === 0) return;
  const markers = missing
    .map(
      (id) =>
        `<w:commentRangeStart w:id="${id}"/><w:commentRangeEnd w:id="${id}"/>` +
        `<w:r><w:commentReference w:id="${id}"/></w:r>`,
    )
    .join("");
  const lastPClose = xml.lastIndexOf("</w:p>");
  xml = lastPClose >= 0 ? `${xml.slice(0, lastPClose)}${markers}${xml.slice(lastPClose)}` : xml;
  files[idx] = { name: "word/document.xml", data: utf8Enc.encode(xml) };
}

/** Registers `word/comments.xml` in `[Content_Types].xml`, `document.xml.rels`, and anchors comment IDs (#828). */
export function ensureDocxCommentsRegistered(
  files: StoredZipFile[],
  commentIds: readonly string[],
): void {
  registerCommentsContentType(files);
  registerCommentsRelationship(files);
  ensureCommentAnchorsInDocument(files, commentIds);
}

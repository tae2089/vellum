import { assertOfficeXmlDepth, OFFICE_MAX_XML_DEPTH } from "./office-limits.js";

export interface BalancedTagMatch {
  tag: string;
  attrs: string;
  body: string;
  full: string;
  start: number;
  end: number;
  openEnd: number;
  closeStart: number;
  selfClosing: boolean;
}

export interface XmlTagMatchStats {
  /** Deterministic character-step count for O(n) linearity tests (#1289). */
  steps: number;
  /** Peak tracked nesting depth observed during the scan. */
  maxDepthSeen: number;
}

export interface MatchBalancedTagsOptions {
  /** Match any namespace prefix when the target tag name contains no `:`. */
  allowPrefix?: boolean;
  /** Override the shared `OFFICE_MAX_XML_DEPTH` cap (intended for focused tests). */
  maxDepth?: number;
  /** Optional mutable counter populated with deterministic scan work. */
  stats?: XmlTagMatchStats;
}

interface RawTagSpan {
  tag: string;
  start: number;
  attrsStart: number;
  attrsEnd: number;
  bodyStart: number;
  bodyEnd: number;
  end: number;
  selfClosing: boolean;
}

interface SpanCollection {
  spans: RawTagSpan[];
  omitted: number;
  limit: number;
}

interface OpenTagFrame {
  tag: string;
  start: number;
  attrsStart: number;
  attrsEnd: number;
  bodyStart: number;
  nested: SpanCollection;
}

function isXmlWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13;
}

// XML 1.0 NameStartChar and NameChar above ASCII. Extensions may use these names
// even when the Office vocabulary being read uses conventional ASCII names.
const NON_ASCII_NAME_START =
  /[\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u02ff\u0370-\u037d\u037f-\u1fff\u200c-\u200d\u2070-\u218f\u2c00-\u2fef\u3001-\ud7ff\uf900-\ufdcf\ufdf0-\ufffd\u{10000}-\u{effff}]/u;

function isNameStartChar(code: number): boolean {
  if (code > 127) return NON_ASCII_NAME_START.test(String.fromCodePoint(code));
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 58;
}

function isNameChar(code: number): boolean {
  if (isNameStartChar(code)) return true;
  if (code > 127)
    return code === 0xb7 || (code >= 0x300 && code <= 0x36f) || code === 0x203f || code === 0x2040;
  return (code >= 48 && code <= 57) || code === 45 || code === 46;
}

function isNameBoundary(xml: string, pos: number): boolean {
  if (pos >= xml.length) return true;
  const code = xml.charCodeAt(pos);
  return isXmlWhitespace(code) || code === 62 /* > */ || code === 47 /* / */;
}

function skipSpecialMarkup(xml: string, lt: number, stats?: XmlTagMatchStats): number {
  const next = xml.charCodeAt(lt + 1);
  if (next === 63 /* ? */) {
    const end = xml.indexOf("?>", lt + 2);
    const nextPos = end < 0 ? xml.length : end + 2;
    if (stats) stats.steps += nextPos - lt;
    return nextPos;
  }
  if (xml.startsWith("<!--", lt)) {
    const end = xml.indexOf("-->", lt + 4);
    const nextPos = end < 0 ? xml.length : end + 3;
    if (stats) stats.steps += nextPos - lt;
    return nextPos;
  }
  if (xml.startsWith("<![CDATA[", lt)) {
    const end = xml.indexOf("]]>", lt + 9);
    const nextPos = end < 0 ? xml.length : end + 3;
    if (stats) stats.steps += nextPos - lt;
    return nextPos;
  }
  const end = xml.indexOf(">", lt + 2);
  const nextPos = end < 0 ? xml.length : end + 1;
  if (stats) stats.steps += nextPos - lt;
  return nextPos;
}

function buildTagEndResult(
  xml: string,
  from: number,
  gt: number,
  stats?: XmlTagMatchStats,
): { gt: number; attrsEnd: number; selfClosing: boolean } {
  if (stats) stats.steps += gt - from + 1;
  let attrsEnd = gt;
  while (attrsEnd > from && isXmlWhitespace(xml.charCodeAt(attrsEnd - 1))) attrsEnd -= 1;
  const selfClosing = attrsEnd > from && xml.charCodeAt(attrsEnd - 1) === 47 /* / */;
  if (selfClosing) attrsEnd -= 1;
  return { gt, attrsEnd, selfClosing };
}

function findTagEnd(
  xml: string,
  from: number,
  stats?: XmlTagMatchStats,
): { gt: number; attrsEnd: number; selfClosing: boolean } | null {
  let quote = 0;
  for (let i = from; i < xml.length; i += 1) {
    const c = xml.charCodeAt(i);
    if (quote !== 0) {
      if (c === quote) quote = 0;
      continue;
    }
    if (c === 34 /* " */ || c === 39 /* ' */) {
      quote = c;
    } else if (c === 62 /* > */) {
      return buildTagEndResult(xml, from, i, stats);
    }
  }
  if (stats) stats.steps += xml.length - from;
  return null;
}

function readTagNameEnd(xml: string, start: number): number {
  let i = start;
  while (i < xml.length) {
    const code = xml.codePointAt(i) ?? 0;
    if (!isNameChar(code)) break;
    i += code > 0xffff ? 2 : 1;
  }
  return i;
}

function matchesTarget(tag: string, targetSet: ReadonlySet<string>, allowPrefix: boolean): boolean {
  if (targetSet.has(tag)) return true;
  if (!allowPrefix) return false;
  const colon = tag.lastIndexOf(":");
  return colon >= 0 && targetSet.has(tag.slice(colon + 1));
}

function decrementCount(counts: Map<string, number>, tag: string): void {
  const prev = counts.get(tag) ?? 0;
  if (prev <= 1) counts.delete(tag);
  else counts.set(tag, prev - 1);
}

function keepSpan(collection: SpanCollection, span: RawTagSpan): void {
  if (collection.spans.length < collection.limit) collection.spans.push(span);
  else collection.omitted += 1;
}

function handleClosingTag(
  tagName: string,
  closeEnd: number,
  closeStart: number,
  stack: OpenTagFrame[],
  openCounts: Map<string, number>,
  topLevel: SpanCollection,
): void {
  if (!openCounts.has(tagName)) return;
  let matchIdx = -1;
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    if (stack[i]?.tag === tagName) {
      matchIdx = i;
      break;
    }
  }
  if (matchIdx < 0) return;
  while (stack.length - 1 > matchIdx) {
    const unclosed = stack.pop();
    if (unclosed) decrementCount(openCounts, unclosed.tag);
  }
  const frame = stack.pop();
  if (!frame) return;
  decrementCount(openCounts, frame.tag);
  keepSpan(stack.at(-1)?.nested ?? topLevel, {
    tag: frame.tag,
    start: frame.start,
    attrsStart: frame.attrsStart,
    attrsEnd: frame.attrsEnd,
    bodyStart: frame.bodyStart,
    bodyEnd: closeStart,
    end: closeEnd,
    selfClosing: false,
  });
}

function materializeSpan(xml: string, span: RawTagSpan): BalancedTagMatch {
  return {
    tag: span.tag,
    attrs: xml.slice(span.attrsStart, span.attrsEnd),
    body: xml.slice(span.bodyStart, span.bodyEnd),
    full: xml.slice(span.start, span.end),
    start: span.start,
    end: span.end,
    openEnd: span.bodyStart,
    closeStart: span.bodyEnd,
    selfClosing: span.selfClosing,
  };
}

type TagVisitor = (
  tag: string,
  attrs: string,
  start: number,
  closing: boolean,
  selfClosing: boolean,
  end: number,
) => void;

/** Reuse the balanced scanner for namespace scopes, skipping comments and CDATA. */
export function visitOfficeTags(xml: string, visit: TagVisitor) {
  collectTopLevelSpans(xml, new Set(), undefined, visit);
}

interface ScanContext {
  visit?: TagVisitor;
  xml: string;
  targetSet: ReadonlySet<string>;
  allowPrefix: boolean;
  maxDepth: number;
  stats: XmlTagMatchStats | undefined;
  topLevel: SpanCollection;
  stack: OpenTagFrame[];
  openCounts: Map<string, number>;
}

function recordTrackedOpen(
  ctx: ScanContext,
  tagName: string,
  lt: number,
  nameEnd: number,
  tagEnd: { gt: number; attrsEnd: number; selfClosing: boolean },
): void {
  const nextPos = tagEnd.gt + 1;
  if (tagEnd.selfClosing) {
    keepSpan(ctx.stack.at(-1)?.nested ?? ctx.topLevel, {
      tag: tagName,
      start: lt,
      attrsStart: nameEnd,
      attrsEnd: tagEnd.attrsEnd,
      bodyStart: nextPos,
      bodyEnd: nextPos,
      end: nextPos,
      selfClosing: true,
    });
    return;
  }
  const depth = ctx.stack.length + 1;
  if (ctx.stats && depth > ctx.stats.maxDepthSeen) ctx.stats.maxDepthSeen = depth;
  assertOfficeXmlDepth(depth, ctx.maxDepth);
  ctx.stack.push({
    tag: tagName,
    start: lt,
    attrsStart: nameEnd,
    attrsEnd: tagEnd.attrsEnd,
    bodyStart: nextPos,
    nested: { spans: [], omitted: 0, limit: ctx.topLevel.limit },
  });
  ctx.openCounts.set(tagName, (ctx.openCounts.get(tagName) ?? 0) + 1);
}

function stepTagAt(ctx: ScanContext, lt: number): number {
  const { xml, stats } = ctx;
  const nextCode = xml.charCodeAt(lt + 1);
  if (nextCode === 33 /* ! */ || nextCode === 63 /* ? */) {
    return skipSpecialMarkup(xml, lt, stats);
  }
  const isClose = nextCode === 47 /* / */;
  const nameStart = isClose ? lt + 2 : lt + 1;
  if (nameStart >= xml.length || !isNameStartChar(xml.codePointAt(nameStart) ?? 0)) {
    return lt + 1;
  }
  const nameEnd = readTagNameEnd(xml, nameStart);
  if (stats) stats.steps += nameEnd - nameStart;
  if (!isNameBoundary(xml, nameEnd)) return lt + 1;
  const tagEnd = findTagEnd(xml, nameEnd, stats);
  if (!tagEnd) return -1;

  const tagName = xml.slice(nameStart, nameEnd);
  const nextPos = tagEnd.gt + 1;
  ctx.visit?.(
    tagName,
    xml.slice(nameEnd, tagEnd.attrsEnd),
    lt,
    isClose,
    tagEnd.selfClosing,
    nextPos,
  );
  if (matchesTarget(tagName, ctx.targetSet, ctx.allowPrefix)) {
    if (isClose) {
      handleClosingTag(tagName, nextPos, lt, ctx.stack, ctx.openCounts, ctx.topLevel);
    } else {
      recordTrackedOpen(ctx, tagName, lt, nameEnd, tagEnd);
    }
  }
  return nextPos;
}

function collectTopLevelSpans(
  xml: string,
  targetSet: ReadonlySet<string>,
  options?: MatchBalancedTagsOptions,
  visit?: TagVisitor,
  limit = Number.POSITIVE_INFINITY,
): SpanCollection {
  const ctx: ScanContext = {
    visit,
    xml,
    targetSet,
    allowPrefix: options?.allowPrefix ?? false,
    maxDepth: options?.maxDepth ?? OFFICE_MAX_XML_DEPTH,
    stats: options?.stats,
    topLevel: { spans: [], omitted: 0, limit },
    stack: [],
    openCounts: new Map(),
  };
  const { stats } = ctx;
  let pos = 0;
  while (pos < xml.length) {
    const lt = xml.indexOf("<", pos);
    if (lt < 0) {
      if (stats) stats.steps += xml.length - pos;
      break;
    }
    if (stats) stats.steps += lt - pos + 1;
    const nextPos = stepTagAt(ctx, lt);
    if (nextPos < 0) break;
    pos = nextPos;
  }
  for (const frame of ctx.stack) {
    for (const span of frame.nested.spans) keepSpan(ctx.topLevel, span);
    ctx.topLevel.omitted += frame.nested.omitted;
  }
  return ctx.topLevel;
}

/**
 * Finds all top-level balanced matches for any tag in `tagNames` in a single O(n) pass
 * while enforcing the shared `OFFICE_MAX_XML_DEPTH` nesting limit (#1289).
 */
export function matchBalancedTags(
  xml: string,
  tagNames: readonly string[],
  options?: MatchBalancedTagsOptions,
): BalancedTagMatch[] {
  if (tagNames.length === 0 || xml.length === 0) return [];
  const { spans } = collectTopLevelSpans(xml, new Set(tagNames), options);
  return spans.map((span) => materializeSpan(xml, span));
}

export function extractFirstBalancedBody(xml: string, tag: string): string | undefined {
  return matchBalancedTags(xml, [tag])[0]?.body;
}

/** Single-pass helper returning all top-level balanced inner bodies for `tag` (#1289). */
export function extractAllTagBodies(xml: string, tag: string): string[] {
  return matchBalancedTags(xml, [tag]).map((m) => m.body);
}

/** Retains only the first `limit` bodies and counts later balanced matches in the same scan. */
export function extractLimitedTagBodies(xml: string, tag: string, limit: number) {
  const { spans, omitted } = collectTopLevelSpans(xml, new Set([tag]), undefined, undefined, limit);
  return { bodies: spans.map(({ bodyStart, bodyEnd }) => xml.slice(bodyStart, bodyEnd)), omitted };
}

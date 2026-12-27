import { matchBalancedTags } from "../office-xml-balance.js";
import type { RawChangeSpan } from "./docx-review-xml.js";
import { decodeXml } from "./docx-xml-utils.js";

export type DocxReviewDecision = "accept" | "reject";

export interface DocxMoveRange {
  id: string;
  name: string;
  kind: "from" | "to";
  start: number;
  end: number;
}

export interface DocxMovePair {
  moveName?: string;
  from?: RawChangeSpan;
  to?: RawChangeSpan;
}

export interface DocxFormatChangeInfo {
  id: string;
  author: string;
  date: string;
  tag: "rPrChange" | "pPrChange" | "tblPrChange" | "sectPrChange";
  start: number;
  end: number;
}

function readAttrLocal(attrs: string, name: string): string {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  const match = re.exec(attrs);
  return decodeXml(match?.[1] ?? match?.[2] ?? "");
}

function extractMoveText(xml: string, span: RawChangeSpan): string {
  if (span.selfClosing) return "";
  const inner = xml.slice(span.openEnd, span.closeStart);
  const re = /<w:(?:t|delText)(?:\s[^>]*)?>([\s\S]*?)<\/w:(?:t|delText)>/g;
  const parts: string[] = [];
  let m = re.exec(inner);
  while (m !== null) {
    parts.push(decodeXml(m[1] ?? ""));
    m = re.exec(inner);
  }
  return parts.join("");
}

/** Collects `w:moveFromRangeStart/End` and `w:moveToRangeStart/End` intervals. */
export function findMoveRanges(xml: string): DocxMoveRange[] {
  const startRe = /<w:(moveFrom|moveTo)RangeStart(\s[^>]*?)\s*\/?>/g;
  const endRe = /<w:(moveFrom|moveTo)RangeEnd(\s[^>]*?)\s*\/?>/g;
  const ends = new Map<string, number>();
  let em = endRe.exec(xml);
  while (em !== null) {
    const kind = em[1] === "moveTo" ? "to" : "from";
    const id = readAttrLocal(em[2] ?? "", "w:id");
    if (id) ends.set(`${kind}:${id}`, em.index + em[0].length);
    em = endRe.exec(xml);
  }
  const ranges: DocxMoveRange[] = [];
  let sm = startRe.exec(xml);
  while (sm !== null) {
    const kind = sm[1] === "moveTo" ? "to" : "from";
    const attrs = sm[2] ?? "";
    const id = readAttrLocal(attrs, "w:id");
    const name = readAttrLocal(attrs, "w:name");
    const end = ends.get(`${kind}:${id}`) ?? sm.index + sm[0].length;
    if (id && name) ranges.push({ id, name, kind, start: sm.index, end });
    sm = startRe.exec(xml);
  }
  return ranges;
}

function enclosingMoveName(
  ranges: readonly DocxMoveRange[],
  kind: "from" | "to",
  span: RawChangeSpan,
): string | undefined {
  for (const r of ranges) {
    if (r.kind === kind && span.start >= r.start && span.end <= r.end) return r.name;
  }
  return undefined;
}

function matchByName(
  froms: readonly RawChangeSpan[],
  tos: readonly RawChangeSpan[],
  ranges: readonly DocxMoveRange[],
  usedFrom: Set<number>,
  usedTo: Set<number>,
  pairs: DocxMovePair[],
): void {
  const toByName = new Map<string, number>();
  for (let j = 0; j < tos.length; j++) {
    const span = tos[j];
    if (!span) continue;
    const name = enclosingMoveName(ranges, "to", span);
    if (name && !toByName.has(name)) toByName.set(name, j);
  }
  for (let i = 0; i < froms.length; i++) {
    const from = froms[i];
    if (!from) continue;
    const name = enclosingMoveName(ranges, "from", from);
    if (!name) continue;
    const j = toByName.get(name);
    if (j === undefined || usedTo.has(j)) continue;
    usedFrom.add(i);
    usedTo.add(j);
    pairs.push({ moveName: name, from, to: tos[j] });
  }
}

function matchByText(
  xml: string,
  froms: readonly RawChangeSpan[],
  tos: readonly RawChangeSpan[],
  usedFrom: Set<number>,
  usedTo: Set<number>,
  pairs: DocxMovePair[],
): void {
  for (let i = 0; i < froms.length; i++) {
    if (usedFrom.has(i)) continue;
    const from = froms[i];
    if (!from) continue;
    const fromText = extractMoveText(xml, from);
    if (!fromText) continue;
    const j = tos.findIndex((t, idx) => !usedTo.has(idx) && extractMoveText(xml, t) === fromText);
    if (j >= 0) {
      usedFrom.add(i);
      usedTo.add(j);
      pairs.push({ from, to: tos[j] });
    }
  }
}

function appendUnpairedMoves(
  froms: readonly RawChangeSpan[],
  tos: readonly RawChangeSpan[],
  ranges: readonly DocxMoveRange[],
  usedFrom: ReadonlySet<number>,
  usedTo: ReadonlySet<number>,
  pairs: DocxMovePair[],
): void {
  for (let i = 0; i < froms.length; i++) {
    if (usedFrom.has(i)) continue;
    const from = froms[i];
    const moveName = from ? enclosingMoveName(ranges, "from", from) : undefined;
    pairs.push({ ...(moveName ? { moveName } : {}), from });
  }
  for (let j = 0; j < tos.length; j++) {
    if (usedTo.has(j)) continue;
    const to = tos[j];
    const moveName = to ? enclosingMoveName(ranges, "to", to) : undefined;
    pairs.push({ ...(moveName ? { moveName } : {}), to });
  }
}

/** Pairs `<w:moveFrom>` and `<w:moveTo>` spans by range `w:name`, then exact text fallback (#1157). */
export function pairMoveSpans(xml: string, spans: readonly RawChangeSpan[]): DocxMovePair[] {
  const froms = spans.filter((s) => s.tag === "moveFrom");
  const tos = spans.filter((s) => s.tag === "moveTo");
  if (froms.length === 0 && tos.length === 0) return [];
  const ranges = findMoveRanges(xml);
  const usedFrom = new Set<number>();
  const usedTo = new Set<number>();
  const pairs: DocxMovePair[] = [];
  matchByName(froms, tos, ranges, usedFrom, usedTo, pairs);
  matchByText(xml, froms, tos, usedFrom, usedTo, pairs);
  appendUnpairedMoves(froms, tos, ranges, usedFrom, usedTo, pairs);
  return pairs;
}

/** Finds all `<w:moveFrom>` / `<w:moveTo>` IDs belonging to the same move pair as `changeId`. */
export function resolvePairedMoveIds(
  xml: string,
  spans: readonly RawChangeSpan[],
  id: string,
): Set<string> {
  const matched = new Set<string>([id]);
  for (const pair of pairMoveSpans(xml, spans)) {
    const fId = pair.from ? readAttrLocal(pair.from.attrs, "w:id") : "";
    const tId = pair.to ? readAttrLocal(pair.to.attrs, "w:id") : "";
    const hitsName = Boolean(pair.moveName && pair.moveName === id);
    if (hitsName || (fId && fId === id) || (tId && tId === id)) {
      if (fId) matched.add(fId);
      if (tId) matched.add(tId);
    }
  }
  return matched;
}

/** Strips `<w:moveFromRangeStart/End>` and `<w:moveToRangeStart/End>` markers from XML (#1157). */
export function stripMoveRangeMarkers(xml: string, onlyRangeIds?: ReadonlySet<string>): string {
  const markerRe =
    /<w:(?:moveFrom|moveTo)Range(?:Start|End)(\s[^>]*?)(?:\/>|><\/w:(?:moveFrom|moveTo)Range(?:Start|End)>)/g;
  return xml.replace(markerRe, (full, attrs: string) => {
    if (!onlyRangeIds) return "";
    const id = readAttrLocal(attrs, "w:id");
    return id && onlyRangeIds.has(id) ? "" : full;
  });
}

/** Collects range marker IDs associated with a resolved set of move `w:id` values. */
export function collectRangeIdsForMoveIds(
  xml: string,
  spans: readonly RawChangeSpan[],
  moveIds: ReadonlySet<string>,
): Set<string> {
  const ranges = findMoveRanges(xml);
  const rangeIds = new Set<string>();
  const targetNames = new Set<string>();
  for (const s of spans) {
    if (s.tag !== "moveFrom" && s.tag !== "moveTo") continue;
    const id = readAttrLocal(s.attrs, "w:id");
    if (!id || !moveIds.has(id)) continue;
    const name = enclosingMoveName(ranges, s.tag === "moveFrom" ? "from" : "to", s);
    if (name) targetNames.add(name);
  }
  for (const r of ranges) {
    if (targetNames.has(r.name)) rangeIds.add(r.id);
  }
  return rangeIds;
}

/** Lists remaining formatting revision elements (`w:rPrChange`, `w:pPrChange`, etc.) (#1157). */
export function findRemainingFormatChanges(documentXml: string): DocxFormatChangeInfo[] {
  const nodes = matchBalancedTags(documentXml, [
    "w:rPrChange",
    "w:pPrChange",
    "w:tblPrChange",
    "w:sectPrChange",
  ]);
  return nodes.map((node) => {
    const tag = node.tag.slice(2) as DocxFormatChangeInfo["tag"];
    const headerMatch = /^<w:[a-zA-Z]+(\s[^>]*?)?\/?>/.exec(node.full);
    const attrs = headerMatch?.[1] ?? "";
    return {
      id: readAttrLocal(attrs, "w:id"),
      author: readAttrLocal(attrs, "w:author"),
      date: readAttrLocal(attrs, "w:date"),
      tag,
      start: node.start,
      end: node.end,
    };
  });
}

function resolveSingleRPr(
  rPrXml: string,
  decide: (id: string) => DocxReviewDecision | null,
): string {
  const changes = matchBalancedTags(rPrXml, ["w:rPrChange"]);
  if (changes.length === 0) return rPrXml;
  const ch = changes[changes.length - 1];
  if (!ch) return rPrXml;
  const attrs = /^<w:rPrChange(\s[^>]*?)?\/?>/.exec(ch.full)?.[1] ?? "";
  const decision = decide(readAttrLocal(attrs, "w:id"));
  if (decision === null) return rPrXml;
  if (decision === "accept") {
    return `${rPrXml.slice(0, ch.start)}${rPrXml.slice(ch.end)}`;
  }
  const prevRPr = matchBalancedTags(ch.body, ["w:rPr"])[0];
  return prevRPr ? prevRPr.full : "";
}

/** Applies accept/reject decisions to `<w:rPrChange>` blocks inside `<w:rPr>` elements (#1157). */
export function transformRunPropChanges(
  xml: string,
  decide: (id: string) => DocxReviewDecision | null,
): string {
  if (!xml.includes("rPrChange")) return xml;
  const rPrNodes = matchBalancedTags(xml, ["w:rPr"]);
  if (rPrNodes.length === 0) return xml;
  const out: string[] = [];
  let cursor = 0;
  for (const node of rPrNodes) {
    out.push(xml.slice(cursor, node.start));
    out.push(resolveSingleRPr(node.full, decide));
    cursor = node.end;
  }
  out.push(xml.slice(cursor));
  return out.join("");
}

import { type BalancedTagMatch, matchBalancedTags } from "../office-xml-balance.js";
import {
  findTopLevelChangeSpans,
  type RawChangeSpan,
  type RawChangeTag,
} from "./docx-review-xml.js";

export type ReviewDecision = "accept" | "reject";
export type ChangeDecider = (span: RawChangeSpan) => ReviewDecision | null;

const NON_EMPTY_P_CONTENT_RE =
  /<w:(?:t|delText|tab|br|cr|drawing|pict|object|sym|fldChar|fldSimple|instrText|hyperlink|oMath|oMathPara|footnoteReference|endnoteReference|commentReference|ins|del|moveFrom|moveTo|ptab|noBreakHyphen|softHyphen|sectPr)(?=[\s/>])/;

export const SECT_PR_RE = /<w:sectPr(?=[\s/>])/;

function convertDelTextToText(innerXml: string): string {
  return innerXml.replace(/<w:delText(\s[^>]*)?>/g, "<w:t$1>").replace(/<\/w:delText>/g, "</w:t>");
}

function resolveChangeReplacement(
  tag: RawChangeTag,
  inner: string,
  decision: ReviewDecision,
): string {
  if (tag === "ins" || tag === "moveTo") {
    return decision === "accept" ? inner : "";
  }
  return decision === "accept" ? "" : convertDelTextToText(inner);
}

function renderSingleChangeSpan(
  xml: string,
  span: RawChangeSpan,
  decide: ChangeDecider,
): { text: string; removedAny: boolean } {
  const inner = span.selfClosing ? "" : xml.slice(span.openEnd, span.closeStart);
  const innerResult = span.selfClosing
    ? { xml: "", removedAny: false }
    : transformInlineChanges(inner, decide);
  const decision = decide(span);
  if (decision !== null) {
    const replacement = span.selfClosing
      ? ""
      : resolveChangeReplacement(span.tag, innerResult.xml, decision);
    return { text: replacement, removedAny: innerResult.removedAny || replacement === "" };
  }
  const text = span.selfClosing
    ? xml.slice(span.start, span.end)
    : `${xml.slice(span.start, span.openEnd)}${innerResult.xml}</w:${span.tag}>`;
  return { text, removedAny: innerResult.removedAny };
}

/** Transforms inline tracked changes while reporting whether any change resolved to empty XML. */
export function transformInlineChanges(
  xml: string,
  decide: ChangeDecider,
): { xml: string; removedAny: boolean } {
  const spans = findTopLevelChangeSpans(xml);
  if (spans.length === 0) return { xml, removedAny: false };
  const out: string[] = [];
  let cursor = 0;
  let removedAny = false;
  for (const span of spans) {
    out.push(xml.slice(cursor, span.start));
    const rendered = renderSingleChangeSpan(xml, span, decide);
    if (rendered.removedAny) removedAny = true;
    out.push(rendered.text);
    cursor = span.end;
  }
  out.push(xml.slice(cursor));
  return { xml: out.join(""), removedAny };
}

/** Returns true when a paragraph body (without direct `<w:pPr>`) has no remaining OOXML content. */
export function isDocxParagraphEmpty(bodyWithoutPPr: string): boolean {
  return !NON_EMPTY_P_CONTENT_RE.test(bodyWithoutPPr);
}

function isMergeOrRemoveMarker(tag: RawChangeTag, decision: ReviewDecision): boolean {
  return (
    ((tag === "del" || tag === "moveFrom") && decision === "accept") ||
    ((tag === "ins" || tag === "moveTo") && decision === "reject")
  );
}

function stripMarkersFromSlice(
  xml: string,
  decide: ChangeDecider,
): { xml: string; triggered: boolean; strippedAny: boolean } {
  const spans = findTopLevelChangeSpans(xml);
  if (spans.length === 0) return { xml, triggered: false, strippedAny: false };
  const out: string[] = [];
  let cursor = 0;
  let triggered = false;
  let strippedAny = false;
  for (const span of spans) {
    out.push(xml.slice(cursor, span.start));
    const decision = decide(span);
    if (decision !== null) {
      strippedAny = true;
      if (isMergeOrRemoveMarker(span.tag, decision)) triggered = true;
    } else {
      out.push(xml.slice(span.start, span.end));
    }
    cursor = span.end;
  }
  out.push(xml.slice(cursor));
  return { xml: out.join(""), triggered, strippedAny };
}

/** Strips decided tracked-change markers from `<w:pPr><w:rPr>...</w:rPr></w:pPr>` (#1355). */
export function resolvePPrMarkers(
  pPr: BalancedTagMatch,
  decide: ChangeDecider,
): { xml: string; mergeNext: boolean; hadSectionBreak: boolean } {
  const hadSectionBreak = SECT_PR_RE.test(pPr.body);
  if (pPr.selfClosing) return { xml: pPr.full, mergeNext: false, hadSectionBreak };
  const rPrNodes = matchBalancedTags(pPr.body, ["w:rPr"]);
  if (rPrNodes.length === 0) return { xml: pPr.full, mergeNext: false, hadSectionBreak };

  const out: string[] = [];
  let cursor = 0;
  let mergeNext = false;
  let strippedAny = false;
  for (const rPr of rPrNodes) {
    out.push(pPr.body.slice(cursor, rPr.start));
    if (rPr.selfClosing) {
      out.push(rPr.full);
    } else {
      const res = stripMarkersFromSlice(rPr.body, decide);
      if (res.triggered) mergeNext = true;
      if (res.strippedAny) strippedAny = true;
      if (!res.strippedAny || res.xml.trim().length > 0) {
        out.push(`<w:rPr${rPr.attrs}>${res.xml}</w:rPr>`);
      }
    }
    cursor = rPr.end;
  }
  out.push(pPr.body.slice(cursor));
  const nextBody = out.join("");
  if (strippedAny && nextBody.trim().length === 0) {
    return { xml: "", mergeNext, hadSectionBreak };
  }
  return { xml: `<w:pPr${pPr.attrs}>${nextBody}</w:pPr>`, mergeNext, hadSectionBreak };
}

/** Strips decided tracked-change markers from `<w:trPr>` and flags row removal (#1469). */
export function resolveTrPrMarkers(
  trPr: BalancedTagMatch,
  decide: ChangeDecider,
): { xml: string; removeRow: boolean } {
  if (trPr.selfClosing) return { xml: trPr.full, removeRow: false };
  const res = stripMarkersFromSlice(trPr.body, decide);
  if (res.triggered) return { xml: "", removeRow: true };
  if (res.strippedAny && res.xml.trim().length === 0) return { xml: "", removeRow: false };
  return { xml: `<w:trPr${trPr.attrs}>${res.xml}</w:trPr>`, removeRow: false };
}

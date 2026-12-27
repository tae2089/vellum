import { findBalancedTagRange, findTopLevelTagRanges } from "./docx-paragraph-scan.js";
import { decodeXml, encodeTextWithTabsAndBreaks } from "./docx-xml-utils.js";

export interface StylePatch {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
}

interface InlineTextNode {
  start: number;
  end: number;
  innerStart: number;
  innerEnd: number;
  text: string;
  rawXml?: string;
}

const OFF_STYLE_VAL_RE = /(?:^|\s)w:val\s*=\s*(?:"(?:0|false|off|none)"|'(?:0|false|off|none)')/i;

function buildStyleTagRegex(tag: "w:b" | "w:i" | "w:u"): RegExp {
  return new RegExp(`<${tag}(?:\\s[^>]*)?\\/>|<${tag}(?:\\s[^>]*)?>[\\s\\S]*?<\\/${tag}>`, "g");
}

function applyRunToggleProp(
  rPrInner: string,
  tag: "w:b" | "w:i" | "w:u",
  enabled: boolean,
  onTag: string,
): string {
  const re = buildStyleTagRegex(tag);
  if (!enabled) return rPrInner.replace(re, "");
  let emitted = false;
  const replaced = rPrInner.replace(re, (match) => {
    if (emitted) return "";
    emitted = true;
    return OFF_STYLE_VAL_RE.test(match) ? onTag : match;
  });
  return emitted ? replaced : `${replaced}${onTag}`;
}

function mergeRunStyleProps(rPrInner: string, style: StylePatch): string {
  let out = rPrInner;
  if (style.bold !== undefined) out = applyRunToggleProp(out, "w:b", style.bold, "<w:b/>");
  if (style.italic !== undefined) out = applyRunToggleProp(out, "w:i", style.italic, "<w:i/>");
  if (style.underline !== undefined) {
    out = applyRunToggleProp(out, "w:u", style.underline, '<w:u w:val="single"/>');
  }
  return out;
}

function applyStylePatchToRPrInner(rPrInner: string, style: StylePatch): string {
  const chg = findBalancedTagRange(rPrInner, "w:rPrChange");
  if (!chg) return mergeRunStyleProps(rPrInner, style);
  const active = `${rPrInner.slice(0, chg.start)}${rPrInner.slice(chg.end)}`;
  return `${mergeRunStyleProps(active, style)}${rPrInner.slice(chg.start, chg.end)}`;
}

function applyStyleToRunXml(runXml: string, style: StylePatch): string {
  const openEnd = runXml.indexOf(">");
  if (openEnd < 0 || runXml.endsWith("/>")) return runXml;
  const openTag = runXml.slice(0, openEnd + 1);
  const body = runXml.slice(openEnd + 1, runXml.lastIndexOf("</w:r>"));
  const rPrRange = findBalancedTagRange(body, "w:rPr");
  if (!rPrRange) {
    const props = mergeRunStyleProps("", style);
    return props ? `${openTag}<w:rPr>${props}</w:rPr>${body}</w:r>` : runXml;
  }
  const inner = rPrRange.selfClosing ? "" : body.slice(rPrRange.openEnd, rPrRange.closeStart);
  const merged = applyStylePatchToRPrInner(inner, style);
  const nextRPr = merged ? `<w:rPr>${merged}</w:rPr>` : "";
  return `${openTag}${body.slice(0, rPrRange.start)}${nextRPr}${body.slice(rPrRange.end)}</w:r>`;
}

/**
 * Applies bold/italic/underline flags directly inside existing `<w:r>` runs without
 * flattening `<w:ins>`, `<w:del>`, `<w:hyperlink>`, bookmarks, footnotes, or `<w:rFonts>` (#925, #937).
 */
export function applyStylePatchPreservingMarkup(innerXml: string, style: StylePatch): string {
  if (style.bold === undefined && style.italic === undefined && style.underline === undefined) {
    return innerXml;
  }
  const out: string[] = [];
  let cursor = 0;
  while (cursor < innerXml.length) {
    const run = findBalancedTagRange(innerXml, "w:r", cursor);
    if (!run) {
      out.push(innerXml.slice(cursor));
      break;
    }
    out.push(innerXml.slice(cursor, run.start));
    out.push(applyStyleToRunXml(innerXml.slice(run.start, run.end), style));
    cursor = run.end;
  }
  return out.join("");
}

function isInsideRanges(
  pos: number,
  ranges: ReadonlyArray<{ start: number; end: number }>,
): boolean {
  return ranges.some((r) => pos >= r.start && pos < r.end);
}

function collectInlineTextNodes(xml: string): InlineTextNode[] {
  const skipRanges = [
    ...findTopLevelTagRanges(xml, "w:pict"),
    ...findTopLevelTagRanges(xml, "w:drawing"),
  ];
  const nodes: InlineTextNode[] = [];
  const re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:br\b[^>]*\/>/g;
  let m = re.exec(xml);
  while (m) {
    if (isInsideRanges(m.index, skipRanges)) {
      m = re.exec(xml);
      continue;
    }
    const full = m[0];
    if (full.startsWith("<w:tab")) {
      nodes.push({
        start: m.index,
        end: m.index + full.length,
        innerStart: m.index,
        innerEnd: m.index + full.length,
        text: "\t",
        rawXml: full,
      });
    } else if (full.startsWith("<w:br")) {
      nodes.push({
        start: m.index,
        end: m.index + full.length,
        innerStart: m.index,
        innerEnd: m.index + full.length,
        text: "\n",
        rawXml: full,
      });
    } else {
      const innerStart = m.index + full.indexOf(">") + 1;
      const innerEnd = m.index + full.lastIndexOf("</w:t>");
      nodes.push({
        start: m.index,
        end: m.index + full.length,
        innerStart,
        innerEnd,
        text: decodeXml(m[1] ?? ""),
      });
    }
    m = re.exec(xml);
  }
  return nodes;
}

function formatTextFragment(text: string): string {
  return encodeTextWithTabsAndBreaks(text);
}

function computeDiffWindow(oldText: string, newText: string) {
  let prefix = 0;
  const maxPrefix = Math.min(oldText.length, newText.length);
  while (prefix < maxPrefix && oldText[prefix] === newText[prefix]) prefix += 1;

  let suffix = 0;
  const maxSuffix = Math.min(oldText.length - prefix, newText.length - prefix);
  while (
    suffix < maxSuffix &&
    oldText[oldText.length - 1 - suffix] === newText[newText.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  return {
    editStart: prefix,
    editEnd: oldText.length - suffix,
    replacement: newText.slice(prefix, newText.length - suffix),
  };
}

function isTypedBreakNode(node: InlineTextNode): boolean {
  return Boolean(node.rawXml && node.text === "\n" && node.rawXml !== "<w:br/>");
}

function formatSpecialNodeReplacement(
  node: InlineTextNode,
  localStart: number,
  localEnd: number,
  insertHere: string,
): string | null {
  if (!node.rawXml) return null;
  if (localStart === 0 && localEnd === 0) {
    return `${insertHere ? formatTextFragment(insertHere) : ""}${node.rawXml}`;
  }
  if (localStart === node.text.length && localEnd === node.text.length) {
    return `${node.rawXml}${insertHere ? formatTextFragment(insertHere) : ""}`;
  }
  if (isTypedBreakNode(node) && insertHere.includes("\n")) {
    const breakPos = insertHere.indexOf("\n");
    const before = insertHere.slice(0, breakPos);
    const after = insertHere.slice(breakPos + 1);
    return `${before ? formatTextFragment(before) : ""}${node.rawXml}${after ? formatTextFragment(after) : ""}`;
  }
  return null;
}

function buildNodeSpanReplacement(
  node: InlineTextNode,
  nStart: number,
  editStart: number,
  editEnd: number,
  insertHere: string,
): { start: number; end: number; xml: string } {
  const localStart = Math.max(0, editStart - nStart);
  const localEnd = Math.min(node.text.length, editEnd - nStart);
  const preserved = formatSpecialNodeReplacement(node, localStart, localEnd, insertHere);
  if (preserved !== null) return { start: node.start, end: node.end, xml: preserved };
  const nextNodeText = `${node.text.slice(0, localStart)}${insertHere}${node.text.slice(localEnd)}`;
  const isSpecial = node.innerStart === node.start;
  const xml =
    nextNodeText === "" ? (isSpecial ? "" : "<w:t></w:t>") : formatTextFragment(nextNodeText);
  return { start: node.start, end: node.end, xml };
}

function patchNodesByDiff(
  innerXml: string,
  nodes: InlineTextNode[],
  oldText: string,
  newText: string,
): string | null {
  const { editStart, editEnd, replacement } = computeDiffWindow(oldText, newText);
  let pos = 0;
  const replacements: Array<{ start: number; end: number; xml: string }> = [];
  let inserted = false;
  for (const node of nodes) {
    const nStart = pos;
    const nEnd = pos + node.text.length;
    pos = nEnd;
    if (nEnd < editStart || nStart > editEnd) continue;
    if (editStart === editEnd && inserted) continue;
    replacements.push(
      buildNodeSpanReplacement(node, nStart, editStart, editEnd, inserted ? "" : replacement),
    );
    inserted = true;
  }
  if (replacements.length === 0) return null;
  replacements.sort((a, b) => b.start - a.start);
  let out = innerXml;
  for (const r of replacements) out = out.slice(0, r.start) + r.xml + out.slice(r.end);
  return out;
}

function findNewlineIndices(text: string, from: number, to: number): number[] {
  const indices: number[] = [];
  for (let i = from; i < to; i += 1) {
    if (text[i] === "\n") indices.push(i);
  }
  return indices;
}

function pairTypedBreakAnchors(
  nodes: InlineTextNode[],
  oldText: string,
  newText: string,
): Array<{ node: InlineTextNode; oldOffset: number; newOffset: number }> {
  const { editStart, editEnd, replacement } = computeDiffWindow(oldText, newText);
  if (editStart >= editEnd || !replacement.includes("\n")) return [];
  const candidates: Array<{ node: InlineTextNode; oldOffset: number }> = [];
  let pos = 0;
  for (const node of nodes) {
    if (isTypedBreakNode(node) && pos >= editStart && pos < editEnd) {
      candidates.push({ node, oldOffset: pos });
    }
    pos += node.text.length;
  }
  if (candidates.length === 0) return [];
  const newOffsets = findNewlineIndices(replacement, 0, replacement.length).map(
    (rel) => editStart + rel,
  );
  const count = Math.min(candidates.length, newOffsets.length);
  const pairs: Array<{ node: InlineTextNode; oldOffset: number; newOffset: number }> = [];
  for (let i = 0; i < count; i += 1) {
    const candidate = candidates[i];
    const newOffset = newOffsets[i];
    if (candidate && newOffset !== undefined) {
      pairs.push({ node: candidate.node, oldOffset: candidate.oldOffset, newOffset });
    }
  }
  return pairs;
}

function patchSegmentRelativeToAnchor(
  xmlSlice: string,
  oldSlice: string,
  newSlice: string,
  insertAtEnd: boolean,
): string {
  if (oldSlice === newSlice) return xmlSlice;
  const subNodes = collectInlineTextNodes(xmlSlice);
  if (subNodes.length > 0) {
    return patchNodesByDiff(xmlSlice, subNodes, oldSlice, newSlice) ?? xmlSlice;
  }
  if (oldSlice.length > 0 || newSlice.length === 0) return xmlSlice;
  const frag = formatTextFragment(newSlice);
  return insertAtEnd ? `${xmlSlice}${frag}` : `${frag}${xmlSlice}`;
}

/**
 * Diffs `oldText` vs `newText` and patches only the changed character span inside
 * existing `<w:t>`/`<w:tab/>`/`<w:br/>` nodes, preserving surrounding run styles,
 * typed page/column breaks, hyperlinks, bookmarks, footnotes, comment markers, and
 * tracked changes (#925, #937, #1470).
 */
export function patchParagraphTextInPlace(
  innerXml: string,
  oldText: string,
  newText: string,
): string | null {
  const nodes = collectInlineTextNodes(innerXml);
  if (nodes.length === 0) return null;
  if (oldText === newText) return innerXml;

  const pairs = pairTypedBreakAnchors(nodes, oldText, newText);
  if (pairs.length === 0) return patchNodesByDiff(innerXml, nodes, oldText, newText);

  const parts: string[] = [];
  let xmlCursor = 0;
  let oldCursor = 0;
  let newCursor = 0;
  for (const pair of pairs) {
    parts.push(
      patchSegmentRelativeToAnchor(
        innerXml.slice(xmlCursor, pair.node.start),
        oldText.slice(oldCursor, pair.oldOffset),
        newText.slice(newCursor, pair.newOffset),
        true,
      ),
    );
    parts.push(pair.node.rawXml ?? "<w:br/>");
    xmlCursor = pair.node.end;
    oldCursor = pair.oldOffset + 1;
    newCursor = pair.newOffset + 1;
  }
  parts.push(
    patchSegmentRelativeToAnchor(
      innerXml.slice(xmlCursor),
      oldText.slice(oldCursor),
      newText.slice(newCursor),
      false,
    ),
  );
  return parts.join("");
}

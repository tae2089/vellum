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
}

function mergeRunStyleProps(rPrInner: string, style: StylePatch): string {
  let out = rPrInner;
  if (style.bold === true && !/<w:b(?:\s|\/|>)/.test(out)) out += "<w:b/>";
  if (style.bold === false)
    out = out.replace(/<w:b(?:\s[^>]*)?\/>|<w:b(?:\s[^>]*)?>[\s\S]*?<\/w:b>/g, "");
  if (style.italic === true && !/<w:i(?:\s|\/|>)/.test(out)) out += "<w:i/>";
  if (style.italic === false)
    out = out.replace(/<w:i(?:\s[^>]*)?\/>|<w:i(?:\s[^>]*)?>[\s\S]*?<\/w:i>/g, "");
  if (style.underline === true && !/<w:u(?:\s|\/|>)/.test(out)) out += '<w:u w:val="single"/>';
  if (style.underline === false)
    out = out.replace(/<w:u(?:\s[^>]*)?\/>|<w:u(?:\s[^>]*)?>[\s\S]*?<\/w:u>/g, "");
  return out;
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
  const rawRPr = body.slice(rPrRange.start, rPrRange.end);
  const inner = rPrRange.selfClosing ? "" : body.slice(rPrRange.openEnd, rPrRange.closeStart);
  const merged = mergeRunStyleProps(inner, style);
  const nextRPr = merged ? `<w:rPr>${merged}</w:rPr>` : rawRPr;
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
      });
    } else if (full.startsWith("<w:br")) {
      nodes.push({
        start: m.index,
        end: m.index + full.length,
        innerStart: m.index,
        innerEnd: m.index + full.length,
        text: "\n",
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

function buildNodeSpanReplacement(
  node: InlineTextNode,
  nStart: number,
  editStart: number,
  editEnd: number,
  insertHere: string,
): { start: number; end: number; xml: string } {
  const localStart = Math.max(0, editStart - nStart);
  const localEnd = Math.min(node.text.length, editEnd - nStart);
  const nextNodeText = `${node.text.slice(0, localStart)}${insertHere}${node.text.slice(localEnd)}`;
  const isSpecial = node.innerStart === node.start;
  const xml =
    nextNodeText === "" ? (isSpecial ? "" : "<w:t></w:t>") : formatTextFragment(nextNodeText);
  return { start: node.start, end: node.end, xml };
}

/**
 * Diffs `oldText` vs `newText` and patches only the changed character span inside
 * existing `<w:t>`/`<w:tab/>`/`<w:br/>` nodes, preserving surrounding run styles,
 * hyperlinks, bookmarks, footnotes, comment markers, and tracked changes (#925, #937).
 */
export function patchParagraphTextInPlace(
  innerXml: string,
  oldText: string,
  newText: string,
): string | null {
  const nodes = collectInlineTextNodes(innerXml);
  if (nodes.length === 0) return null;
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

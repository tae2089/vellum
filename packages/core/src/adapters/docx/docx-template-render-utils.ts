import type { DocxTemplatePartKind } from "./docx-template-validate.js";
import { decodeXml, escapeXml, sanitizeXmlText } from "./docx-xml-utils.js";

/** Describes an unresolved placeholder or missing loop path encountered during rendering (#1471). */
export interface DocxTemplateUnfilledItem {
  path: string;
  kind: "placeholder" | "each";
  count: number;
  parts?: DocxTemplatePartKind[];
}

export interface UnfilledAccum {
  path: string;
  kind: "placeholder" | "each";
  count: number;
  parts: Set<DocxTemplatePartKind>;
}

export interface RenderState {
  inTextNode: boolean;
  part?: DocxTemplatePartKind;
  unfilled: Map<string, UnfilledAccum>;
}

export function classifyTemplatePart(entryName: string): DocxTemplatePartKind | undefined {
  if (/^word\/document\.xml$/i.test(entryName)) return "body";
  if (/^word\/header\d*\.xml$/i.test(entryName)) return "header";
  if (/^word\/footer\d*\.xml$/i.test(entryName)) return "footer";
  return undefined;
}

export function recordUnfilled(
  state: RenderState,
  kind: "placeholder" | "each",
  rawPath: string,
): void {
  const path = rawPath.trim();
  if (!path) return;
  const key = `${kind}:${path}`;
  let entry = state.unfilled.get(key);
  if (!entry) {
    entry = { path, kind, count: 0, parts: new Set() };
    state.unfilled.set(key, entry);
  }
  entry.count += 1;
  if (state.part) entry.parts.add(state.part);
}

export function finalizeUnfilled(map: Map<string, UnfilledAccum>): {
  unfilled: DocxTemplateUnfilledItem[];
  warnings: string[];
} {
  const unfilled: DocxTemplateUnfilledItem[] = [];
  const warnings: string[] = [];
  for (const item of map.values()) {
    const parts = item.parts.size > 0 ? Array.from(item.parts) : undefined;
    unfilled.push({
      path: item.path,
      kind: item.kind,
      count: item.count,
      ...(parts ? { parts } : {}),
    });
    const label = item.kind === "each" ? `{{#each ${item.path}}}` : `{{${item.path}}}`;
    const where = parts ? ` in ${parts.join(", ")}` : "";
    warnings.push(`Unfilled ${item.kind} "${label}" (${item.count} occurrence(s)${where})`);
  }
  return { unfilled, warnings };
}

const TEXT_NODE_TAG_RE = /<(\/)?w:t(?:\s[^>]*?)?(\/)?>/g;

export function trackInTextNode(xmlChunk: string, initial: boolean): boolean {
  TEXT_NODE_TAG_RE.lastIndex = 0;
  let inText = initial;
  let m = TEXT_NODE_TAG_RE.exec(xmlChunk);
  while (m) {
    inText = m[1] !== "/" && m[2] !== "/";
    m = TEXT_NODE_TAG_RE.exec(xmlChunk);
  }
  return inText;
}

/**
 * Escapes substituted text for OOXML and converts `\n` / `\r\n` / `\r` (and `\v` via `sanitizeXmlText`)
 * into sibling `<w:br/>` elements when substituting inside a `<w:t>` node (#929, #1471).
 */
export function encodeMultilineForXml(raw: string, inTextNode: boolean): string {
  const normalized = sanitizeXmlText(raw).replace(/\r\n?/g, "\n");
  if (!inTextNode || !normalized.includes("\n")) return escapeXml(normalized);
  const lines = normalized.split("\n");
  const parts: string[] = [escapeXml(lines[0] ?? "")];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const isLast = i === lines.length - 1;
    if (i === 1) parts.push("</w:t>");
    parts.push("<w:br/>");
    if (line.length > 0 || isLast) {
      const attr = /^\s|\s$/.test(line) ? ' xml:space="preserve"' : "";
      parts.push(`<w:t${attr}>${escapeXml(line)}`);
      if (!isLast) parts.push("</w:t>");
    }
  }
  return parts.join("");
}

interface TextNodeSpan {
  innerStart: number;
  innerEnd: number;
  text: string;
}

function collectTextNodes(paragraphInner: string): TextNodeSpan[] {
  const nodes: TextNodeSpan[] = [];
  const re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g;
  let m = re.exec(paragraphInner);
  while (m) {
    const full = m[0];
    nodes.push({
      innerStart: m.index + full.indexOf(">") + 1,
      innerEnd: m.index + full.lastIndexOf("</w:t>"),
      text: decodeXml(m[1] ?? ""),
    });
    m = re.exec(paragraphInner);
  }
  return nodes;
}

function findNodeIndex(
  offsets: readonly number[],
  nodes: readonly { text: string }[],
  pos: number,
): number {
  for (let i = 0; i < nodes.length; i++) {
    const start = offsets[i] ?? 0;
    const len = nodes[i]?.text.length ?? 0;
    if (pos >= start && pos < start + len) return i;
  }
  return -1;
}

function distributePlainRange(
  joined: string,
  from: number,
  to: number,
  offsets: readonly number[],
  nodes: readonly TextNodeSpan[],
  buckets: string[][],
): void {
  if (to <= from) return;
  for (let i = 0; i < nodes.length; i++) {
    const nStart = offsets[i] ?? 0;
    const nEnd = nStart + (nodes[i]?.text.length ?? 0);
    const segStart = Math.max(from, nStart);
    const segEnd = Math.min(to, nEnd);
    if (segEnd > segStart) {
      buckets[i]?.push(joined.slice(segStart, segEnd));
    }
  }
}

/**
 * Stitches `{{...}}` placeholders split across adjacent `<w:t>` runs using per-node buckets
 * so multiple placeholders sharing the same middle run never collide (#738, #795).
 */
export function stitchParagraphRuns(paragraphInner: string): string {
  const nodes = collectTextNodes(paragraphInner);
  if (nodes.length < 2) return paragraphInner;
  const offsets: number[] = [];
  let joined = "";
  for (const n of nodes) {
    offsets.push(joined.length);
    joined += n.text;
  }
  if (!joined.includes("{{")) return paragraphInner;

  const buckets: string[][] = nodes.map(() => []);
  const phRe = /\{\{[\s\S]*?\}\}/g;
  let cursor = 0;
  let sawCrossRun = false;
  let pm = phRe.exec(joined);
  while (pm) {
    const pStart = pm.index;
    const pEnd = pStart + pm[0].length;
    distributePlainRange(joined, cursor, pStart, offsets, nodes, buckets);
    const firstIdx = findNodeIndex(offsets, nodes, pStart);
    const lastIdx = findNodeIndex(offsets, nodes, Math.max(pStart, pEnd - 1));
    if (firstIdx >= 0 && lastIdx > firstIdx) sawCrossRun = true;
    if (firstIdx >= 0) buckets[firstIdx]?.push(pm[0]);
    cursor = pEnd;
    pm = phRe.exec(joined);
  }
  if (!sawCrossRun) return paragraphInner;
  distributePlainRange(joined, cursor, joined.length, offsets, nodes, buckets);

  let out = paragraphInner;
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i];
    if (!node) continue;
    out = `${out.slice(0, node.innerStart)}${escapeXml((buckets[i] ?? []).join(""))}${out.slice(node.innerEnd)}`;
  }
  return out;
}

/** Stitches `{{...}}` placeholders that Word split across multiple adjacent `<w:r><w:t>` runs (#738, #795). */
export function stitchSplitRuns(xml: string): string {
  return xml.replace(/<w:p(\b[^>]*)>([\s\S]*?)<\/w:p>/g, (_m, attrs: string, inner: string) => {
    return `<w:p${attrs}>${stitchParagraphRuns(inner)}</w:p>`;
  });
}

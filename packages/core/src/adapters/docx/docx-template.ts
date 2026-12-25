import { createZipReadBudget, listZipEntries, readZipEntryBytes } from "../office-zip.js";
import { buildStoredZip, type StoredZipFile } from "./docx-serializer.js";

const utf8Enc = new TextEncoder();
const utf8Dec = new TextDecoder("utf-8");

export type DocxTemplateValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | DocxTemplateValue[]
  | { [key: string]: DocxTemplateValue };

export type DocxTemplateData = Record<string, DocxTemplateValue>;

interface TemplateScope {
  value: DocxTemplateValue;
  index?: number;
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

function isTruthy(v: DocxTemplateValue): boolean {
  if (Array.isArray(v)) return v.length > 0;
  return Boolean(v);
}

function resolveFromObj(
  root: DocxTemplateValue,
  parts: readonly string[],
): { found: boolean; value: DocxTemplateValue } {
  let cur: DocxTemplateValue = root;
  for (const part of parts) {
    if (cur && typeof cur === "object" && !Array.isArray(cur) && part in cur) {
      cur = (cur as Record<string, DocxTemplateValue>)[part];
    } else {
      return { found: false, value: undefined };
    }
  }
  return { found: true, value: cur };
}

function lookupPath(scopes: readonly TemplateScope[], rawPath: string): DocxTemplateValue {
  const path = rawPath.trim();
  if (path === "this" || path === ".") return scopes[scopes.length - 1]?.value;
  if (path === "@index") return scopes[scopes.length - 1]?.index;
  if (path === "@number") {
    const idx = scopes[scopes.length - 1]?.index;
    return idx !== undefined ? idx + 1 : undefined;
  }
  const parts = path.split(".").filter(Boolean);
  for (let i = scopes.length - 1; i >= 0; i--) {
    const s = scopes[i];
    if (!s) continue;
    const res = resolveFromObj(s.value, parts);
    if (res.found) return res.value;
  }
  return undefined;
}

function formatValue(v: DocxTemplateValue): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return String(v);
  return "";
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

function buildPlaceholderReplacements(
  nodes: readonly TextNodeSpan[],
  offsets: readonly number[],
  joined: string,
): { start: number; end: number; text: string }[] {
  const replacements: { start: number; end: number; text: string }[] = [];
  const phRe = /\{\{[\s\S]*?\}\}/g;
  let pm = phRe.exec(joined);
  while (pm) {
    const pStart = pm.index;
    const pEnd = pm.index + pm[0].length;
    const firstIdx = findNodeIndex(offsets, nodes, pStart);
    const lastIdx = findNodeIndex(offsets, nodes, Math.max(pStart, pEnd - 1));
    const firstNode = firstIdx >= 0 ? nodes[firstIdx] : undefined;
    const lastNode = lastIdx > firstIdx ? nodes[lastIdx] : undefined;
    if (firstNode && lastNode) {
      const prefixLen = pStart - (offsets[firstIdx] ?? 0);
      const suffixStart = pEnd - (offsets[lastIdx] ?? 0);
      replacements.push({
        start: firstNode.innerStart,
        end: firstNode.innerEnd,
        text: firstNode.text.slice(0, prefixLen) + pm[0],
      });
      for (let k = firstIdx + 1; k < lastIdx; k++) {
        const mid = nodes[k];
        if (mid) replacements.push({ start: mid.innerStart, end: mid.innerEnd, text: "" });
      }
      replacements.push({
        start: lastNode.innerStart,
        end: lastNode.innerEnd,
        text: lastNode.text.slice(suffixStart),
      });
    }
    pm = phRe.exec(joined);
  }
  return replacements;
}

function stitchParagraphRuns(paragraphInner: string): string {
  const nodes = collectTextNodes(paragraphInner);
  if (nodes.length < 2) return paragraphInner;
  const offsets: number[] = [];
  let joined = "";
  for (const n of nodes) {
    offsets.push(joined.length);
    joined += n.text;
  }
  if (!joined.includes("{{")) return paragraphInner;
  const replacements = buildPlaceholderReplacements(nodes, offsets, joined);
  if (replacements.length === 0) return paragraphInner;
  replacements.sort((a, b) => b.start - a.start);
  let out = paragraphInner;
  for (const r of replacements) {
    out = `${out.slice(0, r.start)}${escapeXml(r.text)}${out.slice(r.end)}`;
  }
  return out;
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

/** Stitches `{{...}}` placeholders that Word split across multiple adjacent `<w:r><w:t>` runs (#738). */
export function stitchSplitRuns(xml: string): string {
  return xml.replace(/<w:p(\b[^>]*)>([\s\S]*?)<\/w:p>/g, (_m, attrs: string, inner: string) => {
    return `<w:p${attrs}>${stitchParagraphRuns(inner)}</w:p>`;
  });
}

function expandTableRowLoops(xml: string, scopes: readonly TemplateScope[]): string {
  return xml.replace(
    /<w:tr(\b[^>]*)>([\s\S]*?)<\/w:tr>/g,
    (full, _attrs: string, inner: string) => {
      const openMatch = /\{\{#each\s+([^}]+)\}\}/.exec(inner);
      if (!openMatch?.[1] || !inner.includes("{{/each}}")) return full;
      const closeIdx = inner.lastIndexOf("{{/each}}");
      if (closeIdx < openMatch.index) return full;
      const list = lookupPath(scopes, openMatch[1]);
      if (!Array.isArray(list) || list.length === 0) return "";
      const strippedRow = full.replace(/\{\{#each\s+[^}]+\}\}/, "").replace(/\{\{\/each\}\}/, "");
      return list
        .map((item, idx) => renderBlockXml(strippedRow, [...scopes, { value: item, index: idx }]))
        .join("");
    },
  );
}

function renderEachBlocks(xml: string, scopes: readonly TemplateScope[]): string {
  const re = /\{\{#each\s+([^}]+)\}\}([\s\S]*?)\{\{\/each\}\}/g;
  return xml.replace(re, (_m, path: string, body: string) => {
    const list = lookupPath(scopes, path);
    if (!Array.isArray(list) || list.length === 0) return "";
    return list
      .map((item, idx) => renderBlockXml(body, [...scopes, { value: item, index: idx }]))
      .join("");
  });
}

function renderIfBlocks(xml: string, scopes: readonly TemplateScope[]): string {
  const re = /\{\{#if\s+([^}]+)\}\}([\s\S]*?)\{\{\/if\}\}/g;
  return xml.replace(re, (_m, path: string, body: string) => {
    const elseIdx = body.indexOf("{{else}}");
    const truthy = elseIdx >= 0 ? body.slice(0, elseIdx) : body;
    const falsy = elseIdx >= 0 ? body.slice(elseIdx + "{{else}}".length) : "";
    return renderBlockXml(isTruthy(lookupPath(scopes, path)) ? truthy : falsy, scopes);
  });
}

function renderPlaceholders(xml: string, scopes: readonly TemplateScope[]): string {
  return xml.replace(/\{\{([^#/\s}][^}]*)\}\}/g, (_m, path: string) => {
    return escapeXml(formatValue(lookupPath(scopes, path)));
  });
}

function renderBlockXml(xml: string, scopes: readonly TemplateScope[]): string {
  const withEach = renderEachBlocks(xml, scopes);
  const withIf = renderIfBlocks(withEach, scopes);
  return renderPlaceholders(withIf, scopes);
}

/**
 * Renders a single OOXML template string (`word/document.xml`, headers, footers)
 * with split-run stitching, `{{#each}}` row/block loops, `{{#if}}`, and XML escaping (#738).
 */
export function renderDocxTemplateXml(xml: string, data: DocxTemplateData): string {
  const stitched = stitchSplitRuns(xml);
  const scopes: TemplateScope[] = [{ value: data }];
  const withRows = expandTableRowLoops(stitched, scopes);
  return renderBlockXml(withRows, scopes);
}

const TEMPLATE_XML_PART_RE = /^word\/(?:document|header\d*|footer\d*)\.xml$/i;

/** Generates a filled `.docx` archive from a template DOCX and structured JSON data (#738). */
export async function renderDocxTemplate(
  templateDocxBytes: Uint8Array,
  data: DocxTemplateData,
): Promise<Uint8Array> {
  const entries = listZipEntries(templateDocxBytes);
  const budget = createZipReadBudget();
  const rebuilt: StoredZipFile[] = [];

  for (const entry of entries) {
    const raw = await readZipEntryBytes(templateDocxBytes, entry, { budget });
    if (TEMPLATE_XML_PART_RE.test(entry.name)) {
      const rendered = renderDocxTemplateXml(utf8Dec.decode(raw), data);
      rebuilt.push({ name: entry.name, data: utf8Enc.encode(rendered) });
    } else {
      rebuilt.push({ name: entry.name, data: raw });
    }
  }

  return buildStoredZip(rebuilt);
}

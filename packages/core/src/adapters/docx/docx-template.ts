import { createZipReadBudget, listZipEntries, readZipEntryBytes } from "../office-zip.js";
import { buildStoredZip, type StoredZipFile } from "./docx-serializer.js";
import {
  type DocxTemplateFieldAllowlist,
  findNextTemplateBlock,
  pickDocxTemplateData,
} from "./docx-template-blocks.js";
import {
  createMissingFieldsError,
  type DocxTemplateMissingItem,
  type DocxTemplatePartKind,
  type DocxTemplateRequiredSpec,
  type DocxTemplateValidationResult,
  validateDocxTemplateArchive,
  validateDocxTemplateParts,
} from "./docx-template-validate.js";
import { decodeXml, escapeXml } from "./docx-xml-utils.js";

export {
  type DocxTemplateFieldAllowlist,
  type DocxTemplateMissingItem,
  type DocxTemplatePartKind,
  type DocxTemplateRequiredSpec,
  type DocxTemplateValidationResult,
  pickDocxTemplateData,
  validateDocxTemplateParts,
};

/** Optional settings for `renderDocxTemplate` (validation is strictly opt-in, #1255). */
export interface RenderDocxTemplateOptions {
  requiredFields?: readonly DocxTemplateRequiredSpec[];
  blockOnMissing?: boolean;
  onValidation?: (result: DocxTemplateValidationResult) => void;
}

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
    if (cur && typeof cur === "object" && !Array.isArray(cur) && Object.hasOwn(cur, part)) {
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
      const openEnd = openMatch.index + openMatch[0].length;
      const strippedInner =
        inner.slice(0, openMatch.index) +
        inner.slice(openEnd, closeIdx) +
        inner.slice(closeIdx + "{{/each}}".length);
      const strippedRow = full.replace(inner, strippedInner);
      return list
        .map((item, idx) => renderBlockXml(strippedRow, [...scopes, { value: item, index: idx }]))
        .join("");
    },
  );
}

function renderPlaceholders(xml: string, scopes: readonly TemplateScope[]): string {
  return xml.replace(/\{\{([^#/\s}][^}]*)\}\}/g, (_m, path: string) => {
    return escapeXml(formatValue(lookupPath(scopes, path)));
  });
}

/**
 * Single-pass balanced block renderer supporting nested `{{#each}}`/`{{#if}}` blocks
 * without re-interpolating data strings that contain `{{...}}` (#796, #807).
 */
function renderBlockXml(xml: string, scopes: readonly TemplateScope[]): string {
  const out: string[] = [];
  let cursor = 0;
  while (cursor < xml.length) {
    const next = findNextTemplateBlock(xml, cursor);
    if (!next) {
      out.push(renderPlaceholders(xml.slice(cursor), scopes));
      break;
    }
    out.push(renderPlaceholders(xml.slice(cursor, next.start), scopes));
    const { block } = next;
    if (block.kind === "each") {
      const list = lookupPath(scopes, block.expr);
      if (Array.isArray(list)) {
        for (let idx = 0; idx < list.length; idx++) {
          out.push(renderBlockXml(block.body, [...scopes, { value: list[idx], index: idx }]));
        }
      }
    } else {
      const chosen = isTruthy(lookupPath(scopes, block.expr)) ? block.body : (block.elseBody ?? "");
      out.push(renderBlockXml(chosen, scopes));
    }
    cursor = block.end;
  }
  return out.join("");
}

/**
 * Renders a single OOXML template string (`word/document.xml`, headers, footers)
 * with split-run stitching, nested `{{#each}}`/`{{#if}}`, single-pass interpolation, and XML escaping.
 */
export function renderDocxTemplateXml(xml: string, data: DocxTemplateData): string {
  const stitched = stitchSplitRuns(xml);
  const scopes: TemplateScope[] = [{ value: data }];
  const withRows = expandTableRowLoops(stitched, scopes);
  return renderBlockXml(withRows, scopes);
}

const TEMPLATE_XML_PART_RE = /^word\/(?:document|header\d*|footer\d*)\.xml$/i;

/** Generates a filled `.docx` archive from a template DOCX and structured JSON data (#738, #1255). */
export async function renderDocxTemplate(
  templateDocxBytes: Uint8Array,
  data: DocxTemplateData,
  options?: RenderDocxTemplateOptions,
): Promise<Uint8Array> {
  if (options?.requiredFields && options.requiredFields.length > 0) {
    const result = await validateDocxTemplateArchive(
      templateDocxBytes,
      data,
      options.requiredFields,
      { stitchRuns: stitchSplitRuns, isTruthy },
    );
    options.onValidation?.(result);
    if (!result.valid && (options.blockOnMissing ?? true)) {
      throw createMissingFieldsError(result);
    }
  }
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

/** Validates host-specified required fields in a DOCX template archive without generating output (#1255). */
export function validateDocxTemplate(
  templateDocxBytes: Uint8Array,
  data: DocxTemplateData,
  requiredFields: readonly DocxTemplateRequiredSpec[],
): Promise<DocxTemplateValidationResult> {
  return validateDocxTemplateArchive(templateDocxBytes, data, requiredFields, {
    stitchRuns: stitchSplitRuns,
    isTruthy,
  });
}

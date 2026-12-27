import { createZipReadBudget, listZipEntries, readZipEntryBytes } from "../office-zip.js";
import { buildStoredZip, type StoredZipFile } from "./docx-serializer.js";
import {
  type BalancedBlock,
  type DocxTemplateFieldAllowlist,
  findNextTableRow,
  findNextTemplateBlock,
  pickDocxTemplateData,
  type RowEachLoop,
  scanRowEachLoop,
  type TableRowSpan,
} from "./docx-template-blocks.js";
import {
  classifyTemplatePart,
  type DocxTemplateUnfilledItem,
  encodeMultilineForXml,
  finalizeUnfilled,
  type RenderState,
  recordUnfilled,
  stitchSplitRuns,
  trackInTextNode,
  type UnfilledAccum,
} from "./docx-template-render-utils.js";
import {
  createMissingFieldsError,
  type DocxTemplateMissingItem,
  type DocxTemplatePartKind,
  type DocxTemplateRequiredSpec,
  type DocxTemplateValidationResult,
  validateDocxTemplateArchive,
  validateDocxTemplateParts,
} from "./docx-template-validate.js";

export {
  type DocxTemplateFieldAllowlist,
  type DocxTemplateMissingItem,
  type DocxTemplatePartKind,
  type DocxTemplateRequiredSpec,
  type DocxTemplateUnfilledItem,
  type DocxTemplateValidationResult,
  pickDocxTemplateData,
  stitchSplitRuns,
  validateDocxTemplateParts,
};

export interface DocxTemplateXmlRenderResult {
  xml: string;
  unfilled: DocxTemplateUnfilledItem[];
  warnings: string[];
}

export interface DocxTemplateRenderResult {
  bytes: Uint8Array;
  unfilled: DocxTemplateUnfilledItem[];
  warnings: string[];
}

/** Optional settings for `renderDocxTemplate` (validation and reporting are opt-in, #1255, #1471). */
export interface RenderDocxTemplateOptions {
  requiredFields?: readonly DocxTemplateRequiredSpec[];
  blockOnMissing?: boolean;
  onValidation?: (result: DocxTemplateValidationResult) => void;
  onUnfilled?: (unfilled: DocxTemplateUnfilledItem[], warnings: string[]) => void;
}

const utf8Enc = new TextEncoder();
const utf8Dec = new TextDecoder("utf-8");
const PLACEHOLDER_RE = /\{\{\s*([^#/\s}][^}]*)\}\}/g;
const TEMPLATE_XML_PART_RE = /^word\/(?:document|header\d*|footer\d*)\.xml$/i;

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

function lookupPathResult(
  scopes: readonly TemplateScope[],
  rawPath: string,
): { found: boolean; value: DocxTemplateValue } {
  const path = rawPath.trim();
  if (path === "this" || path === ".") {
    const top = scopes[scopes.length - 1];
    return top ? { found: true, value: top.value } : { found: false, value: undefined };
  }
  if (path === "@index" || path === "@number") {
    const idx = scopes[scopes.length - 1]?.index;
    if (idx === undefined) return { found: false, value: undefined };
    return { found: true, value: path === "@index" ? idx : idx + 1 };
  }
  const parts = path.split(".").filter(Boolean);
  for (let i = scopes.length - 1; i >= 0; i--) {
    const s = scopes[i];
    if (!s) continue;
    const res = resolveFromObj(s.value, parts);
    if (res.found) return res;
  }
  return { found: false, value: undefined };
}

function formatValue(v: DocxTemplateValue): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return String(v);
  return "";
}

function renderPlaceholders(
  xml: string,
  scopes: readonly TemplateScope[],
  state: RenderState,
): string {
  const out: string[] = [];
  let cursor = 0;
  PLACEHOLDER_RE.lastIndex = 0;
  let m = PLACEHOLDER_RE.exec(xml);
  while (m?.[1] !== undefined && m.index !== undefined) {
    const plain = xml.slice(cursor, m.index);
    out.push(plain);
    state.inTextNode = trackInTextNode(plain, state.inTextNode);
    const res = lookupPathResult(scopes, m[1]);
    if (!res.found || res.value === undefined || res.value === null) {
      recordUnfilled(state, "placeholder", m[1]);
    }
    out.push(encodeMultilineForXml(formatValue(res.value), state.inTextNode));
    cursor = m.index + m[0].length;
    m = PLACEHOLDER_RE.exec(xml);
  }
  const tail = xml.slice(cursor);
  out.push(tail);
  state.inTextNode = trackInTextNode(tail, state.inTextNode);
  return out.join("");
}

function renderRowLoopXml(
  openTag: string,
  rowInner: string,
  closeTag: string,
  loop: RowEachLoop,
  scopes: readonly TemplateScope[],
  state: RenderState,
): string {
  const res = lookupPathResult(scopes, loop.expr);
  if (!res.found || !Array.isArray(res.value)) {
    recordUnfilled(state, "each", loop.expr);
    return "";
  }
  if (res.value.length === 0) return "";
  const strippedInner =
    rowInner.slice(0, loop.openStart) +
    rowInner.slice(loop.openEnd, loop.closeStart) +
    rowInner.slice(loop.closeEnd);
  return res.value
    .map((item, idx) => {
      const inner = renderBlockXml(strippedInner, [...scopes, { value: item, index: idx }], state);
      return `${openTag}${inner}${closeTag}`;
    })
    .join("");
}

function renderSingleRow(
  xml: string,
  row: TableRowSpan,
  scopes: readonly TemplateScope[],
  state: RenderState,
): string | null {
  const rowInner = xml.slice(row.openEnd, row.closeStart);
  const scan = scanRowEachLoop(rowInner);
  if (scan.status === "unbalanced") return null;
  const openTag = xml.slice(row.start, row.openEnd);
  const closeTag = xml.slice(row.closeStart, row.end);
  if (scan.status === "loop") {
    return renderRowLoopXml(openTag, rowInner, closeTag, scan.loop, scopes, state);
  }
  return `${openTag}${renderBlockXml(rowInner, scopes, state)}${closeTag}`;
}

function renderTemplateBlockNode(
  block: BalancedBlock,
  scopes: readonly TemplateScope[],
  state: RenderState,
): string {
  const res = lookupPathResult(scopes, block.expr);
  if (block.kind === "each") {
    if (!res.found || !Array.isArray(res.value)) {
      recordUnfilled(state, "each", block.expr);
      return "";
    }
    const parts: string[] = [];
    for (let idx = 0; idx < res.value.length; idx++) {
      parts.push(
        renderBlockXml(block.body, [...scopes, { value: res.value[idx], index: idx }], state),
      );
    }
    return parts.join("");
  }
  const chosen = isTruthy(res.value) ? block.body : (block.elseBody ?? "");
  return renderBlockXml(chosen, scopes, state);
}

/**
 * Single-pass balanced block & table-row renderer supporting scoped nested `{{#each}}`/`{{#if}}`
 * blocks and table row loops without re-interpolating substituted values (#796, #807, #1351, #1449, #1471).
 */
function renderBlockXml(xml: string, scopes: readonly TemplateScope[], state: RenderState): string {
  const out: string[] = [];
  let cursor = 0;
  while (cursor < xml.length) {
    const nextBlock = findNextTemplateBlock(xml, cursor);
    const nextRow = findNextTableRow(xml, cursor);
    if (nextRow && (!nextBlock || nextRow.start < nextBlock.start)) {
      const renderedRow = renderSingleRow(xml, nextRow, scopes, state);
      if (renderedRow !== null) {
        out.push(renderPlaceholders(xml.slice(cursor, nextRow.start), scopes, state), renderedRow);
        cursor = nextRow.end;
        continue;
      }
    }
    if (!nextBlock) {
      out.push(renderPlaceholders(xml.slice(cursor), scopes, state));
      break;
    }
    out.push(renderPlaceholders(xml.slice(cursor, nextBlock.start), scopes, state));
    out.push(renderTemplateBlockNode(nextBlock.block, scopes, state));
    cursor = nextBlock.block.end;
  }
  return out.join("");
}

/** Renders a single OOXML template string and reports unfilled placeholders/loops (#1351, #1449, #1471). */
export function renderDocxTemplateXmlWithReport(
  xml: string,
  data: DocxTemplateData,
  part?: DocxTemplatePartKind,
): DocxTemplateXmlRenderResult {
  const stitched = stitchSplitRuns(xml);
  const state: RenderState = { inTextNode: false, part, unfilled: new Map() };
  const rendered = renderBlockXml(stitched, [{ value: data }], state);
  return { xml: rendered, ...finalizeUnfilled(state.unfilled) };
}

/**
 * Renders a single OOXML template string (`word/document.xml`, headers, footers)
 * with split-run stitching, scoped nested loops, single-pass interpolation, `<w:br/>` line breaks, and XML escaping.
 */
export function renderDocxTemplateXml(xml: string, data: DocxTemplateData): string {
  return renderDocxTemplateXmlWithReport(xml, data).xml;
}

/** Generates a filled `.docx` archive along with unfilled placeholder/loop diagnostics (#1471). */
export async function renderDocxTemplateWithReport(
  templateDocxBytes: Uint8Array,
  data: DocxTemplateData,
  options?: RenderDocxTemplateOptions,
): Promise<DocxTemplateRenderResult> {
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
  const mergedUnfilled = new Map<string, UnfilledAccum>();

  for (const entry of entries) {
    const raw = await readZipEntryBytes(templateDocxBytes, entry, { budget });
    if (TEMPLATE_XML_PART_RE.test(entry.name)) {
      const part = classifyTemplatePart(entry.name);
      const stitched = stitchSplitRuns(utf8Dec.decode(raw));
      const state: RenderState = { inTextNode: false, part, unfilled: mergedUnfilled };
      const rendered = renderBlockXml(stitched, [{ value: data }], state);
      rebuilt.push({ name: entry.name, data: utf8Enc.encode(rendered) });
    } else {
      rebuilt.push({ name: entry.name, data: raw });
    }
  }

  const report = finalizeUnfilled(mergedUnfilled);
  options?.onUnfilled?.(report.unfilled, report.warnings);
  return { bytes: buildStoredZip(rebuilt), ...report };
}

/** Generates a filled `.docx` archive from a template DOCX and structured JSON data (#738, #1255). */
export async function renderDocxTemplate(
  templateDocxBytes: Uint8Array,
  data: DocxTemplateData,
  options?: RenderDocxTemplateOptions,
): Promise<Uint8Array> {
  return (await renderDocxTemplateWithReport(templateDocxBytes, data, options)).bytes;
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

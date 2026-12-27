import { VellumError } from "../../errors.js";

const BLOCK_TOKEN_RE = /\{\{\s*(#each\s+[^}\s][^}]*|#if\s+[^}\s][^}]*|\/each|\/if|else)\s*\}\}/g;
const TABLE_ROW_TAG_RE = /<(\/)?w:tr(?:\s[^>]*?)?(\/)?>/g;

export interface BalancedBlock {
  kind: "each" | "if";
  expr: string;
  body: string;
  elseBody?: string;
  end: number;
}

export interface TableRowSpan {
  start: number;
  openEnd: number;
  closeStart: number;
  end: number;
}

export interface RowEachLoop {
  expr: string;
  openStart: number;
  openEnd: number;
  closeStart: number;
  closeEnd: number;
}

export type RowEachScanResult =
  { status: "none" } | { status: "unbalanced" } | { status: "loop"; loop: RowEachLoop };

interface BlockFrame {
  kind: "each" | "if";
  start: number;
  openEnd: number;
  bodyStart: number;
  expr: string;
  elseStart?: number;
  elseEnd?: number;
}

function handleOpenBlock(tag: string, index: number, matchLen: number, stack: BlockFrame[]): void {
  if (tag.startsWith("#each")) {
    stack.push({
      kind: "each",
      start: index,
      openEnd: index + matchLen,
      bodyStart: index + matchLen,
      expr: tag.replace(/^#each\s+/, "").trim(),
    });
    return;
  }
  stack.push({
    kind: "if",
    start: index,
    openEnd: index + matchLen,
    bodyStart: index + matchLen,
    expr: tag.replace(/^#if\s+/, "").trim(),
  });
}

function finalizeBalancedBlock(
  frame: BlockFrame,
  xml: string,
  closeStart: number,
  end: number,
): BalancedBlock {
  if (frame.kind === "if" && frame.elseStart !== undefined && frame.elseEnd !== undefined) {
    return {
      kind: "if",
      expr: frame.expr,
      body: xml.slice(frame.bodyStart, frame.elseStart),
      elseBody: xml.slice(frame.elseEnd, closeStart),
      end,
    };
  }
  return {
    kind: frame.kind,
    expr: frame.expr,
    body: xml.slice(frame.bodyStart, closeStart),
    end,
  };
}

function isOpenTag(tag: string): boolean {
  return /^#(?:each|if)\s+/.test(tag);
}

function stepTemplateStack(
  xml: string,
  tag: string,
  index: number,
  matchLen: number,
  stack: BlockFrame[],
): BalancedBlock | null {
  if (isOpenTag(tag)) {
    handleOpenBlock(tag, index, matchLen, stack);
    return null;
  }
  const top = stack.at(-1);
  if (tag === "else" && stack.length === 1 && top?.kind === "if") {
    top.elseStart = index;
    top.elseEnd = index + matchLen;
    return null;
  }
  if (tag !== "/each" && tag !== "/if") return null;
  const expected = tag === "/each" ? "each" : "if";
  if (!top || top.kind !== expected) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Mismatched template tag "{{${tag}}}" at offset ${index}.`,
    );
  }
  stack.pop();
  return stack.length === 0 ? finalizeBalancedBlock(top, xml, index, index + matchLen) : null;
}

/**
 * Finds the next balanced top-level `{{#each}}...{{/each}}` or `{{#if}}...{{/if}}` block,
 * properly matching nested blocks and throwing with offset on mismatch (#807, #1471).
 */
export function findNextTemplateBlock(
  xml: string,
  from: number,
): { start: number; block: BalancedBlock } | null {
  BLOCK_TOKEN_RE.lastIndex = from;
  const first = BLOCK_TOKEN_RE.exec(xml);
  if (!first?.[1] || first.index === undefined) return null;
  const firstTag = first[1].trim();
  if (!isOpenTag(firstTag)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Unexpected template tag "{{${firstTag}}}" at offset ${first.index}.`,
    );
  }

  const stack: BlockFrame[] = [];
  handleOpenBlock(firstTag, first.index, first[0].length, stack);
  let tok = BLOCK_TOKEN_RE.exec(xml);
  while (tok?.[1] && tok.index !== undefined) {
    const done = stepTemplateStack(xml, tok[1].trim(), tok.index, tok[0].length, stack);
    if (done) return { start: first.index, block: done };
    tok = BLOCK_TOKEN_RE.exec(xml);
  }
  const unclosed = stack.at(-1);
  throw new VellumError(
    "PAGE_OPERATION_FAILED",
    `Unclosed template block "{{#${unclosed?.kind ?? "block"} ${unclosed?.expr ?? ""}}}" at offset ${unclosed?.start ?? first.index}.`,
  );
}

/** Finds the next balanced `<w:tr>...</w:tr>` span starting at or after `from` (#1351, #1449). */
export function findNextTableRow(xml: string, from: number): TableRowSpan | null {
  TABLE_ROW_TAG_RE.lastIndex = from;
  let depth = 0;
  let start = -1;
  let openEnd = -1;
  let m = TABLE_ROW_TAG_RE.exec(xml);
  while (m) {
    const isClose = m[1] === "/";
    const isSelfClosing = m[2] === "/";
    if (!isSelfClosing) {
      if (!isClose) {
        if (depth === 0) {
          start = m.index;
          openEnd = m.index + m[0].length;
        }
        depth += 1;
      } else if (depth > 0) {
        depth -= 1;
        if (depth === 0) {
          return { start, openEnd, closeStart: m.index, end: m.index + m[0].length };
        }
      }
    }
    m = TABLE_ROW_TAG_RE.exec(xml);
  }
  return null;
}

function collectNestedRowRanges(inner: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  let cursor = 0;
  while (cursor < inner.length) {
    const row = findNextTableRow(inner, cursor);
    if (!row) break;
    ranges.push({ start: row.start, end: row.end });
    cursor = row.end;
  }
  return ranges;
}

function isInsideRanges(
  pos: number,
  ranges: ReadonlyArray<{ start: number; end: number }>,
): boolean {
  for (const r of ranges) {
    if (pos >= r.start && pos < r.end) return true;
  }
  return false;
}

function scanRowToken(
  tag: string,
  index: number,
  len: number,
  stack: BlockFrame[],
  loops: RowEachLoop[],
): boolean {
  if (isOpenTag(tag)) {
    handleOpenBlock(tag, index, len, stack);
    return true;
  }
  const top = stack.at(-1);
  if (tag === "else") return stack.length === 1 && top?.kind === "if";
  if (tag !== "/each" && tag !== "/if") return true;
  const expected = tag === "/each" ? "each" : "if";
  if (!top || top.kind !== expected) return false;
  stack.pop();
  if (stack.length === 0 && top.kind === "each") {
    loops.push({
      expr: top.expr,
      openStart: top.start,
      openEnd: top.openEnd,
      closeStart: index,
      closeEnd: index + len,
    });
  }
  return true;
}

/**
 * Inspects a single `<w:tr>` body (excluding nested `<w:tr>` spans) to determine if it is
 * a self-contained row loop, plain/nested row, or part of a multi-row unbalanced block.
 */
export function scanRowEachLoop(rowInner: string): RowEachScanResult {
  const nested = collectNestedRowRanges(rowInner);
  const stack: BlockFrame[] = [];
  const loops: RowEachLoop[] = [];
  BLOCK_TOKEN_RE.lastIndex = 0;
  let tok = BLOCK_TOKEN_RE.exec(rowInner);
  while (tok?.[1] && tok.index !== undefined) {
    if (!isInsideRanges(tok.index, nested)) {
      const ok = scanRowToken(tok[1].trim(), tok.index, tok[0].length, stack, loops);
      if (!ok) return { status: "unbalanced" };
    }
    tok = BLOCK_TOKEN_RE.exec(rowInner);
  }
  if (stack.length > 0) return { status: "unbalanced" };
  if (loops.length === 1 && loops[0]) return { status: "loop", loop: loops[0] };
  return { status: "none" };
}

/** Allowlist schema for `pickDocxTemplateData` (#945). */
export type DocxTemplateFieldAllowlist = {
  [key: string]: true | readonly string[] | DocxTemplateFieldAllowlist;
};

function pickObjectWithSchema(
  source: Record<string, unknown>,
  allowlist: DocxTemplateFieldAllowlist,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(allowlist)) {
    if (!Object.hasOwn(source, key)) continue;
    const raw = source[key];
    if (spec === true) {
      out[key] = raw;
    } else if (Array.isArray(spec)) {
      if (!Array.isArray(raw)) continue;
      out[key] = raw.map((item) => {
        if (!item || typeof item !== "object" || Array.isArray(item)) return item;
        const rowOut: Record<string, unknown> = {};
        const rec = item as Record<string, unknown>;
        for (const col of spec) {
          if (Object.hasOwn(rec, col)) rowOut[col] = rec[col];
        }
        return rowOut;
      });
    } else if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      out[key] = pickObjectWithSchema(
        raw as Record<string, unknown>,
        spec as DocxTemplateFieldAllowlist,
      );
    }
  }
  return out;
}

/**
 * Returns a fresh DOCX template input object containing ONLY fields explicitly allowed
 * by the host app (preserving source immutability and scoping array row keys, #945).
 */
export function pickDocxTemplateData(
  source: Readonly<Record<string, unknown>>,
  allowlist: DocxTemplateFieldAllowlist,
): Record<string, unknown> {
  return pickObjectWithSchema(source as Record<string, unknown>, allowlist);
}

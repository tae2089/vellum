import { VellumError } from "../../errors.js";

const BLOCK_TOKEN_RE = /\{\{(#each\s+[^}]+|#if\s+[^}]+|\/each|\/if|else)\}\}/g;

export interface BalancedBlock {
  kind: "each" | "if";
  expr: string;
  body: string;
  elseBody?: string;
  end: number;
}

interface BlockFrame {
  kind: "each" | "if";
  start: number;
  bodyStart: number;
  expr: string;
  elseStart?: number;
  elseEnd?: number;
}

function handleOpenBlock(tag: string, index: number, matchLen: number, stack: BlockFrame[]): void {
  if (tag.startsWith("#each ")) {
    stack.push({
      kind: "each",
      start: index,
      bodyStart: index + matchLen,
      expr: tag.slice(6).trim(),
    });
    return;
  }
  stack.push({
    kind: "if",
    start: index,
    bodyStart: index + matchLen,
    expr: tag.slice(3).trim(),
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

function stepTemplateStack(
  xml: string,
  tag: string,
  index: number,
  matchLen: number,
  stack: BlockFrame[],
): BalancedBlock | null {
  if (tag.startsWith("#each ") || tag.startsWith("#if ")) {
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
 * properly matching nested blocks and throwing with offset on mismatch (#807).
 */
export function findNextTemplateBlock(
  xml: string,
  from: number,
): { start: number; block: BalancedBlock } | null {
  BLOCK_TOKEN_RE.lastIndex = from;
  const first = BLOCK_TOKEN_RE.exec(xml);
  if (!first?.[1] || first.index === undefined) return null;
  const firstTag = first[1].trim();
  if (!firstTag.startsWith("#each ") && !firstTag.startsWith("#if ")) {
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

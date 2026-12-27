import { VellumError } from "../../errors.js";
import { listZipEntries, readZipEntryBytes } from "../office-zip.js";
import type { DocxTemplateData, DocxTemplateValue } from "./docx-template.js";
import { findNextTemplateBlock } from "./docx-template-blocks.js";

const utf8Dec = new TextDecoder("utf-8");

export type DocxTemplatePartKind = "body" | "header" | "footer";

/** Host-declared required field specification for opt-in DOCX template validation (#1255). */
export interface DocxTemplateRequiredSpec {
  /** Host-supplied identifier returned on missing reports (never raw template text/values). */
  id: string;
  /** Dot path matching template placeholders/loops (e.g. `"customer.name"` or `"items.price"`). */
  path: string;
}

export interface DocxTemplateMissingItem {
  id: string;
  missingCount: number;
  parts: DocxTemplatePartKind[];
  rowPaths?: number[][];
}

export interface DocxTemplateValidationResult {
  valid: boolean;
  totalMissingCount: number;
  missing: DocxTemplateMissingItem[];
}

export interface DocxTemplateValidationContext {
  stitchRuns: (xml: string) => string;
  isTruthy: (value: DocxTemplateValue) => boolean;
}

interface ValidationScope {
  value: DocxTemplateValue;
  prefix: string;
  rowPath: number[];
}

interface MissingAccum {
  id: string;
  missingCount: number;
  parts: Set<DocxTemplatePartKind>;
  rowPaths: number[][];
}

function classifyPartKind(entryName: string): DocxTemplatePartKind | null {
  if (/^word\/document\.xml$/i.test(entryName)) return "body";
  if (/^word\/header\d*\.xml$/i.test(entryName)) return "header";
  if (/^word\/footer\d*\.xml$/i.test(entryName)) return "footer";
  return null;
}

function isPresentValue(value: DocxTemplateValue): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === "number") return !Number.isNaN(value);
  if (typeof value === "boolean") return true;
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

function resolveObjPath(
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

function lookupWithScope(
  scopes: readonly ValidationScope[],
  rawPath: string,
): { value: DocxTemplateValue; qualifiedPath: string; rowPath: number[] } {
  const path = rawPath.trim();
  const top = scopes[scopes.length - 1];
  if (path === "this" || path === ".") {
    return {
      value: top?.value,
      qualifiedPath: top?.prefix || "this",
      rowPath: top?.rowPath ?? [],
    };
  }
  if (path === "@index" || path === "@number") {
    return { value: 0, qualifiedPath: path, rowPath: top?.rowPath ?? [] };
  }
  const parts = path.split(".").filter(Boolean);
  for (let i = scopes.length - 1; i >= 0; i--) {
    const scope = scopes[i];
    if (!scope) continue;
    const res = resolveObjPath(scope.value, parts);
    if (res.found) {
      const qualifiedPath = scope.prefix ? `${scope.prefix}.${path}` : path;
      return { value: res.value, qualifiedPath, rowPath: scope.rowPath };
    }
  }
  const fallbackPrefix = top?.prefix ? `${top.prefix}.${path}` : path;
  return { value: undefined, qualifiedPath: fallbackPrefix, rowPath: top?.rowPath ?? [] };
}

function findRequiredSpecs(
  specs: readonly DocxTemplateRequiredSpec[],
  qualifiedPath: string,
  rawPath: string,
  hasScopePrefix: boolean,
): DocxTemplateRequiredSpec[] {
  const exact = specs.filter((s) => s.path === qualifiedPath);
  if (exact.length > 0) return exact;
  const trimmed = rawPath.trim();
  if (!hasScopePrefix) return specs.filter((s) => s.path === trimmed);
  return specs.filter((s) => s.path === trimmed);
}

function recordMissing(
  acc: Map<string, MissingAccum>,
  spec: DocxTemplateRequiredSpec,
  part: DocxTemplatePartKind,
  rowPath: number[],
): void {
  let entry = acc.get(spec.id);
  if (!entry) {
    entry = { id: spec.id, missingCount: 0, parts: new Set(), rowPaths: [] };
    acc.set(spec.id, entry);
  }
  entry.missingCount += 1;
  entry.parts.add(part);
  if (rowPath.length > 0) entry.rowPaths.push([...rowPath]);
}

function checkPlaceholdersInSlice(
  slice: string,
  scopes: readonly ValidationScope[],
  part: DocxTemplatePartKind,
  specs: readonly DocxTemplateRequiredSpec[],
  acc: Map<string, MissingAccum>,
): void {
  const topPrefix = scopes[scopes.length - 1]?.prefix ?? "";
  const re = /\{\{\s*([^#/\s}][^}]*)\}\}/g;
  let m = re.exec(slice);
  while (m !== null) {
    const rawPath = (m[1] ?? "").trim();
    if (rawPath && rawPath !== "else") {
      const resolved = lookupWithScope(scopes, rawPath);
      if (!isPresentValue(resolved.value)) {
        const matched = findRequiredSpecs(
          specs,
          resolved.qualifiedPath,
          rawPath,
          Boolean(topPrefix),
        );
        for (const spec of matched) recordMissing(acc, spec, part, resolved.rowPath);
      }
    }
    m = re.exec(slice);
  }
}

function checkListPathRequired(
  rawExpr: string,
  listVal: DocxTemplateValue,
  qualifiedPath: string,
  rowPath: number[],
  hasScopePrefix: boolean,
  part: DocxTemplatePartKind,
  specs: readonly DocxTemplateRequiredSpec[],
  acc: Map<string, MissingAccum>,
): void {
  if (Array.isArray(listVal) && listVal.length > 0) return;
  const matched = findRequiredSpecs(specs, qualifiedPath, rawExpr, hasScopePrefix);
  for (const spec of matched) recordMissing(acc, spec, part, rowPath);
}

function walkValidationXml(
  xml: string,
  scopes: readonly ValidationScope[],
  part: DocxTemplatePartKind,
  specs: readonly DocxTemplateRequiredSpec[],
  acc: Map<string, MissingAccum>,
  ctx: DocxTemplateValidationContext,
): void {
  let cursor = 0;
  while (cursor < xml.length) {
    const next = findNextTemplateBlock(xml, cursor);
    if (!next) {
      checkPlaceholdersInSlice(xml.slice(cursor), scopes, part, specs, acc);
      break;
    }
    checkPlaceholdersInSlice(xml.slice(cursor, next.start), scopes, part, specs, acc);
    const { block } = next;
    const top = scopes[scopes.length - 1];
    if (block.kind === "each") {
      const resolved = lookupWithScope(scopes, block.expr);
      checkListPathRequired(
        block.expr,
        resolved.value,
        resolved.qualifiedPath,
        resolved.rowPath,
        Boolean(top?.prefix),
        part,
        specs,
        acc,
      );
      if (Array.isArray(resolved.value)) {
        for (let idx = 0; idx < resolved.value.length; idx++) {
          const item = resolved.value[idx];
          walkValidationXml(
            block.body,
            [
              ...scopes,
              { value: item, prefix: resolved.qualifiedPath, rowPath: [...resolved.rowPath, idx] },
            ],
            part,
            specs,
            acc,
            ctx,
          );
        }
      }
    } else {
      const cond = lookupWithScope(scopes, block.expr);
      const chosen = ctx.isTruthy(cond.value) ? block.body : (block.elseBody ?? "");
      walkValidationXml(chosen, scopes, part, specs, acc, ctx);
    }
    cursor = block.end;
  }
}

function finalizeValidationResult(acc: Map<string, MissingAccum>): DocxTemplateValidationResult {
  const missing: DocxTemplateMissingItem[] = [];
  let totalMissingCount = 0;
  for (const item of acc.values()) {
    totalMissingCount += item.missingCount;
    missing.push({
      id: item.id,
      missingCount: item.missingCount,
      parts: Array.from(item.parts),
      ...(item.rowPaths.length > 0 ? { rowPaths: item.rowPaths } : {}),
    });
  }
  return { valid: totalMissingCount === 0, totalMissingCount, missing };
}

/** Validates required inputs across DOCX template XML parts without leaking raw text/values (#1255). */
export function validateDocxTemplateParts(
  parts: ReadonlyArray<{ name: string; xml: string }>,
  data: DocxTemplateData,
  requiredFields: readonly DocxTemplateRequiredSpec[],
  ctx: DocxTemplateValidationContext,
): DocxTemplateValidationResult {
  const acc = new Map<string, MissingAccum>();
  if (requiredFields.length === 0) return finalizeValidationResult(acc);
  const rootScope: ValidationScope = { value: data, prefix: "", rowPath: [] };
  for (const part of parts) {
    const kind = classifyPartKind(part.name);
    if (!kind) continue;
    const stitched = ctx.stitchRuns(part.xml);
    walkValidationXml(stitched, [rootScope], kind, requiredFields, acc, ctx);
  }
  return finalizeValidationResult(acc);
}

/** Validates required inputs directly against a `.docx` template archive (#1255). */
export async function validateDocxTemplateArchive(
  templateDocxBytes: Uint8Array,
  data: DocxTemplateData,
  requiredFields: readonly DocxTemplateRequiredSpec[],
  ctx: DocxTemplateValidationContext,
): Promise<DocxTemplateValidationResult> {
  const entries = listZipEntries(templateDocxBytes);
  const parts: Array<{ name: string; xml: string }> = [];
  for (const entry of entries) {
    if (!classifyPartKind(entry.name)) continue;
    const raw = await readZipEntryBytes(templateDocxBytes, entry);
    parts.push({ name: entry.name, xml: utf8Dec.decode(raw) });
  }
  return validateDocxTemplateParts(parts, data, requiredFields, ctx);
}

/** Formats a privacy-safe error containing only missing counts and host-supplied identifiers. */
export function createMissingFieldsError(result: DocxTemplateValidationResult): VellumError {
  const summary = result.missing.map((m) => `${m.id}:${m.missingCount}`).join(", ");
  return new VellumError(
    "PAGE_OPERATION_FAILED",
    `DOCX template validation failed: ${result.totalMissingCount} missing required value(s) [${summary}].`,
  );
}

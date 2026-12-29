import { createHash } from "node:crypto";
import type { XlsxParsedWorkbook } from "../../src/adapters/xlsx/xlsx-types.js";

export interface ParityDiff {
  path: string;
  expected: unknown;
  actual: unknown;
}

export function normalizeValue(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "number") {
    if (Number.isNaN(value)) return "__NaN__";
    if (Object.is(value, -0)) return 0;
    return value;
  }
  if (typeof value !== "object") return value;
  if (value instanceof Uint8Array) {
    return {
      __bytes: value.byteLength,
      sha256: createHash("sha256").update(value).digest("hex").slice(0, 16),
    };
  }
  if (value instanceof Set) {
    return [...value]
      .map(normalizeValue)
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }
  if (value instanceof Map) {
    const entries = [...value.entries()]
      .map(([k, v]) => [String(k), normalizeValue(v)] as const)
      .sort(([a], [b]) => a.localeCompare(b));
    return Object.fromEntries(entries);
  }
  if (Array.isArray(value)) {
    return value.map(normalizeValue);
  }
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    const entry = (value as Record<string, unknown>)[key];
    if (entry !== undefined) out[key] = normalizeValue(entry);
  }
  return out;
}

/** Converts an `XlsxParsedWorkbook` into deterministic JSON-serializable data for golden baselines. */
export function normalizeWorkbookForBaseline(wb: XlsxParsedWorkbook): Record<string, unknown> {
  return normalizeValue(wb) as Record<string, unknown>;
}

function joinPath(base: string, key: string | number): string {
  if (typeof key === "number") return `${base}[${key}]`;
  if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)) return base ? `${base}.${key}` : key;
  return `${base}[${JSON.stringify(key)}]`;
}

function diffArrays(
  expected: readonly unknown[],
  actual: readonly unknown[],
  path: string,
  out: ParityDiff[],
): void {
  const maxLen = Math.max(expected.length, actual.length);
  for (let i = 0; i < maxLen; i++) {
    const itemPath = joinPath(path, i);
    if (i >= expected.length) out.push({ path: itemPath, expected: undefined, actual: actual[i] });
    else if (i >= actual.length)
      out.push({ path: itemPath, expected: expected[i], actual: undefined });
    else diffJsonValues(expected[i], actual[i], itemPath, out);
  }
}

function diffObjects(
  expObj: Record<string, unknown>,
  actObj: Record<string, unknown>,
  path: string,
  out: ParityDiff[],
): void {
  const keys = [...new Set([...Object.keys(expObj), ...Object.keys(actObj)])].sort();
  for (const key of keys) {
    const childPath = joinPath(path, key);
    if (!(key in expObj)) out.push({ path: childPath, expected: undefined, actual: actObj[key] });
    else if (!(key in actObj))
      out.push({ path: childPath, expected: expObj[key], actual: undefined });
    else diffJsonValues(expObj[key], actObj[key], childPath, out);
  }
}

/** Recursively compares two normalized JSON values and returns all structural differences with paths. */
export function diffJsonValues(
  expected: unknown,
  actual: unknown,
  path = "$",
  out: ParityDiff[] = [],
): ParityDiff[] {
  if (Object.is(expected, actual)) return out;
  if (
    expected === null ||
    actual === null ||
    typeof expected !== "object" ||
    typeof actual !== "object"
  ) {
    out.push({ path, expected, actual });
    return out;
  }
  const expArr = Array.isArray(expected);
  if (expArr !== Array.isArray(actual)) {
    out.push({ path, expected, actual });
    return out;
  }
  if (expArr) {
    diffArrays(expected, actual as readonly unknown[], path, out);
  } else {
    diffObjects(expected as Record<string, unknown>, actual as Record<string, unknown>, path, out);
  }
  return out;
}

export function formatParityDiffs(diffs: readonly ParityDiff[], maxLines = 25): string {
  if (diffs.length === 0) return "No differences.";
  const lines = diffs.slice(0, maxLines).map((d) => {
    const exp = JSON.stringify(d.expected);
    const act = JSON.stringify(d.actual);
    return `  - ${d.path}: expected=${exp}, actual=${act}`;
  });
  if (diffs.length > maxLines) {
    lines.push(`  ... and ${diffs.length - maxLines} more difference(s)`);
  }
  return lines.join("\n");
}

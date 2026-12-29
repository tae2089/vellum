import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { VellumError } from "../../src/errors.js";
import { parseDocxDocumentFromWasm } from "../../src/worker/docx-wasm-hydrate.js";
import {
  type OoxmlWasmExports,
  parseDocxArchiveWithWasm,
  setOfficeWasmModule,
} from "../../src/worker/office-wasm-bridge.js";
import { loadRealVellumCoreWasm } from "../xlsx-wasm-parity/load-wasm.js";
import { buildDocxParityCorpus } from "./corpus.js";
import { diffJsonValues, formatParityDiffs, normalizeDocxForBaseline } from "./diff.js";
import { buildDocxErrorCorpus } from "./error-corpus.js";

const BASELINE_DIR = resolve(import.meta.dirname, "baselines");

describe("#3889 DOCX TS/Rust golden parity harness", () => {
  let wasm: OoxmlWasmExports;
  const corpus = buildDocxParityCorpus();
  const errorCorpus = buildDocxErrorCorpus();

  beforeAll(async () => {
    setOfficeWasmModule(null);
    wasm = await loadRealVellumCoreWasm();
  });

  afterAll(() => {
    setOfficeWasmModule(null);
  });

  it("loads real vellum_core.wasm for future Rust DOCX parity checks", () => {
    expect(typeof wasm._malloc).toBe("function");
    expect(typeof wasm._free).toBe("function");
  });

  it("reports the exact JSON path when a parsed DOCX is deliberately mutated", () => {
    const sample = corpus[0];
    expect(sample).toBeDefined();
    if (!sample) return;
    const baselinePath = resolve(BASELINE_DIR, `${sample.id}.json`);
    const expected = JSON.parse(readFileSync(baselinePath, "utf8")) as Record<string, unknown>;
    const mutated = structuredClone(expected) as { title: string };
    mutated.title = "__MUTATED__";
    const diffs = diffJsonValues(expected, mutated);
    expect(diffs).toHaveLength(1);
    expect(diffs[0]?.path).toBe("$.title");
    expect(formatParityDiffs(diffs)).toContain("$.title");
  });

  it("Rust WASM parseDocxArchiveWithWasm matches all 4 committed DOCX baselines with 0 diffs", () => {
    for (const sample of corpus) {
      const id = sample.id;
      const res = parseDocxArchiveWithWasm(sample.bytes, sample.fileName, undefined, wasm);
      expect(res, `[${id}] null WASM result`).not.toBeNull();
      expect(res?.ok, `[${id}] expected ok=true`).toBe(true);
      if (!res?.ok) return;
      expect(res.document.parserPath, `[${id}] parserPath`).toBe("wasm");
      const actual = normalizeDocxForBaseline({
        ...res.document,
        parserPath: "ts",
      } as Parameters<typeof normalizeDocxForBaseline>[0]);
      const baselinePath = resolve(BASELINE_DIR, `${sample.id}.json`);
      expect(existsSync(baselinePath), `Missing baseline file: ${baselinePath}`).toBe(true);
      const expected = JSON.parse(readFileSync(baselinePath, "utf8")) as Record<string, unknown>;
      const diffs = diffJsonValues(expected, actual);
      expect(
        diffs,
        `[${id}] WASM vs committed baseline mismatch:\n${formatParityDiffs(diffs)}`,
      ).toEqual([]);
    }
  });

  it("Rust WASM parseDocxArchiveWithWasm matches all 4 committed DOCX baselines with 0 diffs", () => {
    for (const sample of corpus) {
      const id = sample.id;
      const res = parseDocxArchiveWithWasm(sample.bytes, sample.fileName, undefined, wasm);
      expect(res, `[${id}] null WASM result`).not.toBeNull();
      expect(res?.ok, `[${id}] expected ok=true`).toBe(true);
      if (!res?.ok) return;
      expect(res.document.parserPath, `[${id}] parserPath`).toBe("wasm");
      const actual = normalizeDocxForBaseline({
        ...res.document,
        parserPath: "ts",
      } as Parameters<typeof normalizeDocxForBaseline>[0]);
      const baselinePath = resolve(BASELINE_DIR, `${sample.id}.json`);
      const expected = JSON.parse(readFileSync(baselinePath, "utf8")) as Record<string, unknown>;
      const diffs = diffJsonValues(expected, actual);
      expect(
        diffs,
        `[${sample.id}] WASM vs committed baseline mismatch:\n${formatParityDiffs(diffs)}`,
      ).toEqual([]);
    }
  });

  it("Rust WASM rejects all error corpus DOCX files with expected VellumError codes", () => {
    for (const sample of errorCorpus) {
      const res = parseDocxArchiveWithWasm(sample.bytes, sample.fileName, undefined, wasm);
      expect(res, `[${sample.id}] expected non-null envelope`).not.toBeNull();
      expect(res?.ok, `[${sample.id}] expected ok=false`).toBe(false);
      if (res && !res.ok) {
        expect(res.code, `[${sample.id}] error code`).toBe(sample.expectedCode);
      }
    }
  });

  it("parseDocxDocumentFromWasm throws WASM_LOAD_FAILED when WASM module is unavailable", () => {
    setOfficeWasmModule(null);
    const sample = corpus[0];
    if (!sample) return;
    let caught: unknown;
    try {
      parseDocxDocumentFromWasm(sample.bytes, sample.fileName, undefined, null);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(VellumError);
    expect((caught as VellumError).code).toBe("WASM_LOAD_FAILED");
  });

  it("parses real fixture rich-korean-sample.docx cleanly with Rust WASM", () => {
    const fixturePath = resolve(
      import.meta.dirname,
      "../../../../tests/fixtures/rich-korean-sample.docx",
    );
    const bytes = new Uint8Array(readFileSync(fixturePath));
    const wasmDoc = parseDocxDocumentFromWasm(bytes, "rich-korean-sample.docx", undefined, wasm);
    expect(wasmDoc.parserPath).toBe("wasm");
    expect(wasmDoc.blocks.length).toBeGreaterThan(0);
  });
});

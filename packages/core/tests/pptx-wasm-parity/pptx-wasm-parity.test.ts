import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parsePptxArchive } from "../../src/adapters/pptx/pptx-parser.js";
import { VellumError } from "../../src/errors.js";
import {
  type OoxmlWasmExports,
  parsePptxArchiveWithWasm,
  setOfficeWasmModule,
} from "../../src/worker/office-wasm-bridge.js";
import { loadRealVellumCoreWasm } from "../xlsx-wasm-parity/load-wasm.js";
import { buildPptxErrorCorpus, buildPptxParityCorpus } from "./corpus.js";
import { diffJsonValues, formatParityDiffs, normalizePresentationForBaseline } from "./diff.js";

const BASELINE_DIR = resolve(import.meta.dirname, "baselines");

describe("#3882 PPTX TS/Rust golden parity harness", () => {
  let wasm: OoxmlWasmExports;
  const corpus = buildPptxParityCorpus();
  const errorCorpus = buildPptxErrorCorpus();

  beforeAll(async () => {
    setOfficeWasmModule(null);
    wasm = await loadRealVellumCoreWasm();
  });

  afterAll(() => {
    setOfficeWasmModule(null);
  });

  it("loads real vellum_core.wasm for future Rust PPTX parity checks", () => {
    expect(typeof wasm._malloc).toBe("function");
    expect(typeof wasm._free).toBe("function");
  });

  it("reports the exact JSON path when a parsed presentation is deliberately mutated", async () => {
    const sample = corpus[0];
    expect(sample).toBeDefined();
    if (!sample) return;
    const baselinePath = resolve(BASELINE_DIR, `${sample.id}.json`);
    const expected = JSON.parse(readFileSync(baselinePath, "utf8")) as Record<string, unknown>;
    const mutated = structuredClone(expected) as {
      slides: Array<{ title: string }>;
    };
    expect(mutated.slides[0]).toBeDefined();
    if (mutated.slides[0]) mutated.slides[0].title = "__MUTATED__";
    const diffs = diffJsonValues(expected, mutated);
    expect(diffs).toHaveLength(1);
    expect(diffs[0]?.path).toBe("$.slides[0].title");
    expect(formatParityDiffs(diffs)).toContain("$.slides[0].title");
  });

  it("pure TS parsePptxArchive matches all 3 committed golden baselines with 0 diffs", async () => {
    setOfficeWasmModule(null);
    for (const sample of corpus) {
      const pres = await parsePptxArchive(sample.bytes, sample.fileName);
      expect(pres.parserPath, `[${sample.id}] expected pure TS path`).toBe("ts");
      const actual = normalizePresentationForBaseline(pres);
      const baselinePath = resolve(BASELINE_DIR, `${sample.id}.json`);
      if (process.env.UPDATE_PPTX_BASELINES === "1") {
        mkdirSync(BASELINE_DIR, { recursive: true });
        writeFileSync(baselinePath, `${JSON.stringify(actual, null, 2)}\n`);
        continue;
      }
      expect(existsSync(baselinePath), `Missing baseline file: ${baselinePath}`).toBe(true);
      const expected = JSON.parse(readFileSync(baselinePath, "utf8")) as Record<string, unknown>;
      const diffs = diffJsonValues(expected, actual);
      expect(
        diffs,
        `[${sample.id}] TS vs committed baseline mismatch:\n${formatParityDiffs(diffs)}`,
      ).toEqual([]);
    }
  });

  it("rejects corrupt and limit-exceeding PPTX files with expected VellumError codes", async () => {
    setOfficeWasmModule(null);
    for (const sample of errorCorpus) {
      let caught: unknown;
      try {
        await parsePptxArchive(sample.bytes, sample.fileName, false, sample.options);
      } catch (err) {
        caught = err;
      }
      expect(caught, `[${sample.id}] expected VellumError`).toBeInstanceOf(VellumError);
      expect((caught as VellumError).code, `[${sample.id}] error code`).toBe(sample.expectedCode);
    }
  });

  it("Rust WASM parsePptxArchiveWithWasm matches #3883/#3884 baselines with 0 diffs", () => {
    for (const id of ["master-theme-shapes", "text-bullets-links"]) {
      const sample = corpus.find((s) => s.id === id);
      expect(sample, `Missing corpus sample ${id}`).toBeDefined();
      if (!sample) return;
      const res = parsePptxArchiveWithWasm(sample.bytes, sample.fileName, undefined, wasm);
      expect(res, `[${id}] null WASM result`).not.toBeNull();
      expect(res?.ok, `[${id}] expected ok=true`).toBe(true);
      if (!res?.ok) return;
      expect(res.presentation.parserPath, `[${id}] parserPath`).toBe("wasm");
      const actual = normalizePresentationForBaseline({
        ...res.presentation,
        parserPath: "ts",
      } as Parameters<typeof normalizePresentationForBaseline>[0]);
      const baselinePath = resolve(BASELINE_DIR, `${sample.id}.json`);
      const expected = JSON.parse(readFileSync(baselinePath, "utf8")) as Record<string, unknown>;
      const diffs = diffJsonValues(expected, actual);
      expect(
        diffs,
        `[${sample.id}] WASM vs committed baseline mismatch:\n${formatParityDiffs(diffs)}`,
      ).toEqual([]);
    }
  });

  it("Rust WASM parsePptxArchiveWithWasm matches tables portion of tables-media-charts-comments baseline with 0 diffs", () => {
    const sample = corpus.find((s) => s.id === "tables-media-charts-comments");
    expect(sample).toBeDefined();
    if (!sample) return;
    const res = parsePptxArchiveWithWasm(sample.bytes, sample.fileName, undefined, wasm);
    expect(res?.ok).toBe(true);
    if (!res?.ok) return;
    const baselinePath = resolve(BASELINE_DIR, `${sample.id}.json`);
    const expected = JSON.parse(readFileSync(baselinePath, "utf8")) as {
      slides: Array<{ tables: unknown[] }>;
    };
    const actual = res.presentation.slides as Array<{ tables: unknown[] }>;
    const diffs = diffJsonValues(expected.slides[0]?.tables, actual[0]?.tables);
    expect(
      diffs,
      `[tables-media-charts-comments] tables mismatch:\n${formatParityDiffs(diffs)}`,
    ).toEqual([]);
  });

  it("Rust WASM rejects all error corpus PPTX files with expected VellumError codes", () => {
    for (const sample of errorCorpus) {
      const res = parsePptxArchiveWithWasm(sample.bytes, sample.fileName, sample.options, wasm);
      expect(res, `[${sample.id}] expected non-null envelope`).not.toBeNull();
      expect(res?.ok, `[${sample.id}] expected ok=false`).toBe(false);
      if (res && !res.ok) {
        expect(res.code, `[${sample.id}] error code`).toBe(sample.expectedCode);
      }
    }
  });
});

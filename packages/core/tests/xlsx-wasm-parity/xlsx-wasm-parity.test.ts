import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { VellumError } from "../../src/errors.js";
import { enMessages, koMessages } from "../../src/i18n.js";
import {
  type OoxmlWasmExports,
  parseXlsxWorkbookWithWasm,
  setOfficeWasmModule,
} from "../../src/worker/office-wasm-bridge.js";
import { parseXlsxWorkbookFromWasm } from "../../src/worker/xlsx-wasm-hydrate.js";
import { buildXlsxErrorCorpus, buildXlsxParityCorpus } from "./corpus.js";
import { diffJsonValues, formatParityDiffs, normalizeWorkbookForBaseline } from "./diff.js";
import { loadRealVellumCoreWasm } from "./load-wasm.js";

const BASELINE_DIR = resolve(import.meta.dirname, "baselines");

describe("#3869/#3875 XLSX Rust WASM golden parity harness", () => {
  let wasm: OoxmlWasmExports;
  const corpus = buildXlsxParityCorpus();
  const errorCorpus = buildXlsxErrorCorpus();

  beforeAll(async () => {
    wasm = await loadRealVellumCoreWasm();
  });

  afterAll(() => {
    setOfficeWasmModule(null);
  });

  it("loads real vellum_core.wasm and fails loudly when artifacts are missing", async () => {
    expect(typeof wasm._vellum_rs_parse_xlsx_workbook).toBe("function");
    expect(typeof wasm._vellum_rs_parse_xlsx_workbook_bin).toBe("function");
    await expect(
      loadRealVellumCoreWasm(resolve(import.meta.dirname, "nonexistent-wasm-dir")),
    ).rejects.toThrow(/Missing real vellum_core WASM artifacts/);
  });

  it("reports the exact JSON path when a parsed result is deliberately mutated", () => {
    const sample = corpus[0];
    expect(sample).toBeDefined();
    if (!sample) return;
    const baselinePath = resolve(BASELINE_DIR, `${sample.id}.json`);
    const expected = JSON.parse(readFileSync(baselinePath, "utf8")) as Record<string, unknown>;
    const mutated = structuredClone(expected) as {
      sheets: Array<{ cells: Record<string, { value: string }> }>;
    };
    const firstCell = mutated.sheets[0]?.cells["0:0"];
    expect(firstCell).toBeDefined();
    if (firstCell) firstCell.value = "__MUTATED__";
    const diffs = diffJsonValues(expected, mutated);
    expect(diffs).toHaveLength(1);
    expect(diffs[0]?.path).toBe('$.sheets[0].cells["0:0"].value');
    expect(formatParityDiffs(diffs)).toContain('$.sheets[0].cells["0:0"].value');
  });

  it("full Rust WASM workbook parser matches all 5 committed golden baselines with 0 diffs", () => {
    for (const sample of corpus) {
      const res = parseXlsxWorkbookWithWasm(sample.bytes, sample.fileName, undefined, wasm);
      expect(res, `[${sample.id}] null WASM result`).not.toBeNull();
      expect(res?.ok, `[${sample.id}] parse failed: ${res && !res.ok ? res.message : ""}`).toBe(
        true,
      );
      if (!res?.ok) continue;
      if (sample.id === "media-chart-sparkline") {
        const media = (res.workbook as { media?: unknown }).media;
        expect(media).toBeInstanceOf(Map);
        expect((media as Map<string, Uint8Array>).get("xl/media/image1.png")).toBeInstanceOf(
          Uint8Array,
        );
      }
      const actual = normalizeWorkbookForBaseline(
        res.workbook as unknown as Parameters<typeof normalizeWorkbookForBaseline>[0],
      );
      const baselinePath = resolve(BASELINE_DIR, `${sample.id}.json`);
      expect(existsSync(baselinePath), `Missing baseline file: ${baselinePath}`).toBe(true);
      const expected = JSON.parse(readFileSync(baselinePath, "utf8")) as Record<string, unknown>;
      const diffs = diffJsonValues(expected, actual);
      expect(
        diffs,
        `[${sample.id}] Rust WASM vs committed baseline mismatch:\n${formatParityDiffs(diffs)}`,
      ).toEqual([]);
    }
  });

  it("rejects corrupt and limit-exceeding XLSX files with expected VellumError codes", () => {
    for (const sample of errorCorpus) {
      let caught: unknown;
      try {
        parseXlsxWorkbookFromWasm(sample.bytes, sample.fileName, sample.limitOptions, wasm);
      } catch (err) {
        caught = err;
      }
      expect(caught, `[${sample.id}] expected VellumError`).toBeInstanceOf(VellumError);
      expect((caught as VellumError).code, `[${sample.id}] error code`).toBe(sample.expectedCode);
    }
  });

  it("fails with WASM_LOAD_FAILED and ko/en guidance when WASM is unavailable (#3875)", () => {
    const sample = corpus[0];
    expect(sample).toBeDefined();
    if (!sample) return;
    expect(() =>
      parseXlsxWorkbookFromWasm(sample.bytes, sample.fileName, undefined, null),
    ).toThrowError(VellumError);
    try {
      parseXlsxWorkbookFromWasm(sample.bytes, sample.fileName, undefined, null);
    } catch (err) {
      expect((err as VellumError).code).toBe("WASM_LOAD_FAILED");
    }
    expect(koMessages.errors.WASM_LOAD_FAILED).toContain("/vellum-assets");
    expect(enMessages.errors.WASM_LOAD_FAILED).toContain("/vellum-assets");
  });
});

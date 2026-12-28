import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listZipEntries, readZipEntryText } from "../../src/adapters/office-zip.js";
import { parseXlsxArchive } from "../../src/adapters/xlsx/xlsx-parser.js";
import { VellumError } from "../../src/errors.js";
import {
  lockOfficeParserPath,
  type OoxmlWasmExports,
  parseXlsxSharedStringsWithWasm,
  parseXlsxSheetWithWasm,
  parseXlsxWorkbookWithWasm,
  setOfficeWasmModule,
} from "../../src/worker/office-wasm-bridge.js";
import { buildXlsxErrorCorpus, buildXlsxParityCorpus } from "./corpus.js";
import { diffJsonValues, formatParityDiffs, normalizeWorkbookForBaseline } from "./diff.js";
import { loadRealVellumCoreWasm } from "./load-wasm.js";

const BASELINE_DIR = resolve(import.meta.dirname, "baselines");
const UPDATE_BASELINES = process.env.UPDATE_XLSX_BASELINES === "1";

describe("#3869 XLSX TS vs Rust WASM parity harness", () => {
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
    expect(typeof wasm._vellum_rs_parse_xlsx_sheet_xml).toBe("function");
    expect(typeof wasm._vellum_rs_parse_xlsx_shared_strings_xml).toBe("function");
    await expect(
      loadRealVellumCoreWasm(resolve(import.meta.dirname, "nonexistent-wasm-dir")),
    ).rejects.toThrow(/Missing real vellum_core WASM artifacts/);
  });

  it("matches committed TS golden baselines for all synthetic XLSX samples", async () => {
    setOfficeWasmModule(null);
    lockOfficeParserPath("ts");
    if (UPDATE_BASELINES) mkdirSync(BASELINE_DIR, { recursive: true });
    for (const sample of corpus) {
      const parsed = await parseXlsxArchive(sample.bytes, sample.fileName);
      const actual = normalizeWorkbookForBaseline(parsed);
      const baselinePath = resolve(BASELINE_DIR, `${sample.id}.json`);
      if (UPDATE_BASELINES) {
        writeFileSync(baselinePath, `${JSON.stringify(actual, null, 2)}\n`, "utf8");
      }
      expect(existsSync(baselinePath), `Missing baseline file: ${baselinePath}`).toBe(true);
      const expected = JSON.parse(readFileSync(baselinePath, "utf8")) as Record<string, unknown>;
      const diffs = diffJsonValues(expected, actual);
      expect(diffs, `[${sample.id}] TS baseline mismatch:\n${formatParityDiffs(diffs)}`).toEqual(
        [],
      );
    }
  });

  it("reports the exact JSON path when a parsed result is deliberately mutated", async () => {
    setOfficeWasmModule(null);
    lockOfficeParserPath("ts");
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

  it("fails corrupt and limit-exceeding XLSX files with expected VellumError codes", async () => {
    setOfficeWasmModule(null);
    lockOfficeParserPath("ts");
    for (const sample of errorCorpus) {
      let caught: unknown;
      try {
        await parseXlsxArchive(sample.bytes, sample.fileName, false, sample.limitOptions);
      } catch (err) {
        caught = err;
      }
      expect(caught, `[${sample.id}] expected VellumError`).toBeInstanceOf(VellumError);
      expect((caught as VellumError).code, `[${sample.id}] error code`).toBe(sample.expectedCode);
    }
  });

  it("compares current Rust WASM sheet parser output against TS golden baselines and reports gaps", async () => {
    const gapSummary: Array<{
      sample: string;
      sheet: string;
      diffCount: number;
      samplePaths: string[];
    }> = [];
    for (const sample of corpus) {
      const entries = listZipEntries(sample.bytes);
      const ssEntry = entries.find((e) => e.name.toLowerCase() === "xl/sharedstrings.xml");
      const ssXml = ssEntry ? await readZipEntryText(sample.bytes, ssEntry) : "";
      const sharedStrings = ssXml ? parseXlsxSharedStringsWithWasm(ssXml, wasm) : [];
      const baseline = JSON.parse(
        readFileSync(resolve(BASELINE_DIR, `${sample.id}.json`), "utf8"),
      ) as { sheets: Array<Record<string, unknown>> };
      const sheetEntry = entries.find((e) => e.name.toLowerCase() === "xl/worksheets/sheet1.xml");
      expect(sheetEntry).toBeDefined();
      if (!sheetEntry) continue;
      const sheetXml = await readZipEntryText(sample.bytes, sheetEntry);
      const rustSheet = parseXlsxSheetWithWasm(sheetXml, sharedStrings, 100_000, wasm);
      expect(rustSheet.rows).toBeGreaterThan(0);
      expect(rustSheet.cols).toBeGreaterThan(0);
      const rustCells = Object.fromEntries(
        rustSheet.cells
          .map((c) => [
            `${c.row}:${c.col}`,
            { row: c.row, col: c.col, ref: c.ref, value: c.value, rawType: c.rawType },
          ])
          .sort(([a], [b]) => String(a).localeCompare(String(b))),
      );
      const rustNormalized = {
        rows: rustSheet.rows,
        cols: rustSheet.cols,
        cells: rustCells,
        merges: rustSheet.merges,
      };
      const tsSheet = baseline.sheets[0] ?? {};
      const diffs = diffJsonValues(tsSheet, rustNormalized, `$.${sample.id}.sheets[0]`);
      gapSummary.push({
        sample: sample.id,
        sheet: String(tsSheet.name ?? "sheet1"),
        diffCount: diffs.length,
        samplePaths: diffs.slice(0, 5).map((d) => d.path),
      });
    }
    expect(gapSummary).toHaveLength(corpus.length);
    console.info("[#3869 Rust vs TS XLSX parity gaps]", JSON.stringify(gapSummary, null, 2));
  });

  it("#3872/#3873/#3874 full Rust WASM workbook parser matches all 5 golden baselines with 0 diffs", () => {
    expect(typeof wasm._vellum_rs_parse_xlsx_workbook).toBe("function");
    expect(typeof wasm._vellum_rs_parse_xlsx_workbook_bin).toBe("function");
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
      const expected = JSON.parse(readFileSync(baselinePath, "utf8")) as Record<string, unknown>;
      const diffs = diffJsonValues(expected, actual);
      expect(
        diffs,
        `[${sample.id}] Rust WASM vs TS baseline mismatch:\n${formatParityDiffs(diffs)}`,
      ).toEqual([]);
    }
  });

  it("#3872 full Rust WASM workbook parser rejects corrupt and limit-exceeding XLSX files with expected codes", () => {
    for (const sample of errorCorpus) {
      const res = parseXlsxWorkbookWithWasm(
        sample.bytes,
        sample.fileName,
        sample.limitOptions,
        wasm,
      );
      expect(res, `[${sample.id}] null WASM result`).not.toBeNull();
      expect(res?.ok, `[${sample.id}] expected error envelope`).toBe(false);
      if (res && !res.ok) {
        expect(res.code, `[${sample.id}] error code`).toBe(sample.expectedCode);
      }
    }
  });
});

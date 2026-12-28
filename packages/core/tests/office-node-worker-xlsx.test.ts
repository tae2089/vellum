import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import { XlsxDocumentAdapter } from "../src/adapters/xlsx/xlsx-adapter.js";
import * as xlsxParser from "../src/adapters/xlsx/xlsx-parser.js";
import { getOfficeWasmModule } from "../src/worker/office-wasm-bridge.js";
import {
  parseXlsxOffThread,
  setOfficeWorkerIdleTimeout,
} from "../src/worker/office-worker-client.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = resolve(HERE, "../assets");
const WASM_DIR = resolve(ASSETS_DIR, "wasm");
const DIST_WORKER_DIR = resolve(HERE, "../dist/worker");
const HAS_WASM =
  existsSync(resolve(WASM_DIR, "vellum_core.wasm")) &&
  existsSync(resolve(WASM_DIR, "vellum_core.mjs"));
const HAS_DIST = existsSync(resolve(DIST_WORKER_DIR, "office-worker.js"));

const encoder = new TextEncoder();

function sha256File(filePath: string): string {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

/** Builds a synthetic XLSX whose worksheet XML exceeds 64 KiB so Rust WASM runs inside the worker. */
function makeLargeXlsx(rowCount = 900): Uint8Array {
  const rows: string[] = [];
  for (let r = 1; r <= rowCount; r++) {
    rows.push(
      `<row r="${r}"><c r="A${r}" t="s"><v>0</v></c><c r="B${r}"><v>${r * 10}</v></c><c r="C${r}" t="inlineStr"><is><t>Row-${r}-payload-padding-for-wasm-threshold</t></is></c></row>`,
    );
  }
  const sheetXml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<sheetData>${rows.join("")}</sheetData></worksheet>`;
  const sharedStringsXml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="1" uniqueCount="1">` +
    `<si><t>HeaderLabel</t></si></sst>`;
  const workbookXml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets><sheet name="NodeWasm" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const relsXml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
    `</Relationships>`;

  expect(sheetXml.length).toBeGreaterThan(64 * 1024);
  return buildStoredZip([
    { name: "xl/workbook.xml", data: encoder.encode(workbookXml) },
    { name: "xl/_rels/workbook.xml.rels", data: encoder.encode(relsXml) },
    { name: "xl/sharedStrings.xml", data: encoder.encode(sharedStringsXml) },
    { name: "xl/worksheets/sheet1.xml", data: encoder.encode(sheetXml) },
  ]);
}

afterEach(() => {
  setOfficeWorkerIdleTimeout(0);
  vi.restoreAllMocks();
});

describe.skipIf(!HAS_DIST)("Node worker_threads Office Worker for XLSX (#3870)", () => {
  it.skipIf(!HAS_WASM)(
    "parses XLSX inside worker_threads via local filesystem assetsPath without loading WASM on the calling thread",
    async () => {
      const localParserSpy = vi.spyOn(xlsxParser, "parseXlsxArchive");
      const bytes = makeLargeXlsx(900);
      const assetIntegrity = {
        "vellum_core.wasm": sha256File(resolve(WASM_DIR, "vellum_core.wasm")),
        "vellum_core.mjs": sha256File(resolve(WASM_DIR, "vellum_core.mjs")),
      };

      expect(getOfficeWasmModule()).toBeNull();
      const wb = await parseXlsxOffThread(bytes, "node-local.xlsx", {
        assetsPath: ASSETS_DIR,
        assetIntegrity,
      });

      expect(getOfficeWasmModule()).toBeNull();
      expect(localParserSpy).not.toHaveBeenCalled();
      expect(wb.sheets).toHaveLength(1);
      expect(wb.sheets[0]?.name).toBe("NodeWasm");
      expect(wb.sheets[0]?.cells.get("0:0")?.value).toBe("HeaderLabel");
      expect(wb.sheets[0]?.cells.get("899:1")?.value).toBe("9000");
      expect(wb.sheets[0]?.cells.get("899:2")?.value).toBe(
        "Row-900-payload-padding-for-wasm-threshold",
      );
    },
  );

  it.skipIf(!HAS_WASM)(
    "accepts file:// assetsPath and default bundled assetsPath through XlsxDocumentAdapter",
    async () => {
      const bytes = makeLargeXlsx(900);
      const adapter = new XlsxDocumentAdapter();
      const infoFromFileUrl = await adapter.load(
        { bytes, fileName: "file-url.xlsx", mimeType: "" },
        { assetsPath: pathToFileURL(ASSETS_DIR).href },
      );
      expect(infoFromFileUrl.pageCount).toBeGreaterThan(0);
      expect((await adapter.getPageText(0)).fullText).toContain("HeaderLabel");

      const infoDefault = await adapter.load(
        { bytes, fileName: "default-assets.xlsx", mimeType: "" },
        {},
      );
      expect(infoDefault.pageCount).toBeGreaterThan(0);
      expect(getOfficeWasmModule()).toBeNull();
      adapter.dispose();
    },
  );

  it.skipIf(!HAS_WASM)(
    "rejects with WASM_LOAD_FAILED when Node local asset integrity mismatches",
    async () => {
      const bytes = makeLargeXlsx();
      await expect(
        parseXlsxOffThread(bytes, "bad-hash.xlsx", {
          assetsPath: ASSETS_DIR,
          assetIntegrity: { "vellum_core.wasm": "0".repeat(64) },
        }),
      ).rejects.toMatchObject({ name: "VellumError", code: "WASM_LOAD_FAILED" });
      expect(getOfficeWasmModule()).toBeNull();
    },
  );

  it("propagates VellumError on corrupt XLSX and recovers for the next valid document", async () => {
    const corrupt = encoder.encode("not-a-zip-archive");
    await expect(
      parseXlsxOffThread(corrupt, "corrupt.xlsx", { assetsPath: ASSETS_DIR }),
    ).rejects.toMatchObject({ name: "VellumError", code: "DOCUMENT_OPEN_FAILED" });

    const valid = makeLargeXlsx(900);
    const wb = await parseXlsxOffThread(valid, "recovered.xlsx", { assetsPath: ASSETS_DIR });
    expect(wb.sheets[0]?.cells.get("0:0")?.value).toBe("HeaderLabel");
    expect(getOfficeWasmModule()).toBeNull();
  });

  it("exits a standalone Node process cleanly without hanging on an idle worker", () => {
    const clientUrl = pathToFileURL(resolve(DIST_WORKER_DIR, "office-worker-client.js")).href;
    const bridgeUrl = pathToFileURL(resolve(DIST_WORKER_DIR, "office-wasm-bridge.js")).href;
    const zipUrl = pathToFileURL(resolve(HERE, "../dist/adapters/docx/docx-serializer.js")).href;
    const script = `
      import { parseXlsxOffThread } from ${JSON.stringify(clientUrl)};
      import { getOfficeWasmModule } from ${JSON.stringify(bridgeUrl)};
      import { buildStoredZip } from ${JSON.stringify(zipUrl)};
      const enc = new TextEncoder();
      const rows = Array.from({ length: 900 }, (_, i) => {
        const r = i + 1;
        return '<row r="' + r + '"><c r="A' + r + '" t="inlineStr"><is><t>ExitCheck-' + r + '-padding-for-wasm-threshold</t></is></c></row>';
      }).join('');
      const bytes = buildStoredZip([
        { name: 'xl/workbook.xml', data: enc.encode('<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Exit" sheetId="1" r:id="rId1"/></sheets></workbook>') },
        { name: 'xl/_rels/workbook.xml.rels', data: enc.encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>') },
        { name: 'xl/worksheets/sheet1.xml', data: enc.encode('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' + rows + '</sheetData></worksheet>') },
      ]);
      const wb = await parseXlsxOffThread(bytes, 'exit.xlsx', { assetsPath: ${JSON.stringify(ASSETS_DIR)} });
      console.log(JSON.stringify({ sheet: wb.sheets[0]?.name, mainWasm: getOfficeWasmModule() !== null }));
    `;

    const res = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      encoding: "utf8",
      timeout: 10_000,
    });
    expect(res.error).toBeUndefined();
    expect(res.status).toBe(0);
    expect(JSON.parse(res.stdout.trim())).toEqual({ sheet: "Exit", mainWasm: false });
  });

  it("emits no static node:* imports in built Office Worker modules (browser-bundle safe)", () => {
    const staticNodeImportRe = /\b(?:import|export)\b[^;\n]*["']node:|\brequire\s*\(\s*["']node:/;
    for (const file of [
      "office-node-worker.js",
      "office-worker-session.js",
      "office-worker-client.js",
      "office-worker.js",
    ]) {
      const code = readFileSync(resolve(DIST_WORKER_DIR, file), "utf8");
      expect(code, `${file} must not contain static node:* imports`).not.toMatch(
        staticNodeImportRe,
      );
    }
  });
});

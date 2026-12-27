import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WASM_ABI_SPEC } from "../../../scripts/check-worker-wasm-abi.mjs";

const REPO_ROOT = resolve(process.cwd());
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("Phase 109-3: Worker ABI probe worker_threads ESM execution (#1293)", () => {
  it("runs check-worker-wasm-abi.mjs end-to-end inside a real ESM worker thread", () => {
    const wasmDir = makeTempDir("vellum-worker-abi-");
    // Minimal valid empty WebAssembly module binary (\0asm v1).
    const minimalWasm = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    writeFileSync(join(wasmDir, "pdfium.wasm"), minimalWasm);
    writeFileSync(join(wasmDir, "vellum_core.wasm"), minimalWasm);
    writeFileSync(
      join(wasmDir, "pdfium.mjs"),
      `export default function createPdfiumModule(config) {
        const mod = config || {};
        const nodePath = require("path");
        if (typeof __dirname !== "string" || typeof __filename !== "string") {
          throw new Error("Missing CJS globals");
        }
        if (nodePath.dirname(__filename) !== __dirname) {
          throw new Error("Mismatched __dirname and __filename");
        }
        mod.HEAPU8 = new Uint8Array(64);
        mod.addFunction = () => 1;
        mod.removeFunction = () => undefined;
        for (const name of ${JSON.stringify(WASM_ABI_SPEC.pdfium.required)}) {
          mod[name] = name === "_malloc" ? () => 16 : () => 0;
        }
        setTimeout(() => mod.onRuntimeInitialized?.(), 0);
        return mod;
      }\n`,
    );
    writeFileSync(
      join(wasmDir, "vellum_core.mjs"),
      `export default async function createCoreModule(opts) {
        const mod = {
          HEAPU8: new Uint8Array(64),
          UTF8ToString: (ptr) => (ptr === 42 ? "0.2.0" : ""),
        };
        opts?.instantiateWasm?.({}, () => undefined);
        for (const name of ${JSON.stringify(WASM_ABI_SPEC.core.required)}) {
          if (name === "_vellum_rs_version") mod[name] = () => 42;
          else if (name === "_vellum_rs_store_create") mod[name] = () => 10;
          else if (name === "_vellum_rs_index_create") mod[name] = () => 20;
          else mod[name] = () => 0;
        }
        return mod;
      }\n`,
    );

    const raw = execFileSync(
      "node",
      ["scripts/check-worker-wasm-abi.mjs", "--wasm-dir", wasmDir, "--require-artifacts", "--json"],
      { cwd: REPO_ROOT, encoding: "utf8" },
    );
    const parsed = JSON.parse(raw);
    expect(parsed.status).toBe("degraded");
    expect(raw).not.toContain(wasmDir);
    expect(parsed.modules).toEqual([
      {
        module: "pdfium.wasm",
        status: "degraded",
        requiredMissingCount: 0,
        optionalMissingCount: WASM_ABI_SPEC.pdfium.optional.length,
        smokeOk: true,
      },
      {
        module: "vellum_core.wasm",
        status: "degraded",
        requiredMissingCount: 0,
        optionalMissingCount: WASM_ABI_SPEC.core.optional.length,
        smokeOk: true,
      },
    ]);
  });
});

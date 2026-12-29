#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";

/**
 * Dual-WASM Worker ABI contract (#1293).
 *
 * Required symbols fail the check when missing or non-callable.
 * Optional symbols mark the module "degraded" with an explicit fallback policy
 * so callers never crash on older/minimal builds.
 */
export const WASM_ABI_SPEC = {
  pdfium: {
    module: "pdfium.wasm",
    requiredRuntime: ["HEAPU8", "addFunction", "removeFunction"],
    required: [
      "_malloc",
      "_free",
      "_FPDF_InitLibrary",
      "_FPDF_LoadMemDocument",
      "_FPDF_GetLastError",
      "_FPDF_CloseDocument",
      "_FPDF_GetPageCount",
      "_FPDF_GetPageSizeByIndex",
      "_FPDF_LoadPage",
      "_FPDF_ClosePage",
      "_FPDFBitmap_CreateEx",
      "_FPDFBitmap_FillRect",
      "_FPDFBitmap_Destroy",
      "_FPDF_RenderPageBitmap",
      "_FPDFText_LoadPage",
      "_FPDFText_ClosePage",
      "_FPDFText_CountChars",
      "_FPDFText_GetUnicode",
      "_FPDF_SaveAsCopy",
    ],
    optional: [
      {
        name: "_FPDF_SetSystemFontInfo",
        fallback: "Skip custom CJK/system font mapper registration.",
      },
      { name: "_FPDF_AddInstalledFont", fallback: "Rely on embedded PDF fonts only." },
      {
        name: "_FPDFText_GetText",
        fallback: "Read characters individually via _FPDFText_GetUnicode.",
      },
      {
        name: "_FPDFDest_GetView",
        fallback: "Fall back to page-index-only destination navigation.",
      },
      { name: "_FPDFPageObj_GetClipPath", fallback: "Skip clip-path awareness during redaction." },
      { name: "_FPDFAnnot_GetBorder", fallback: "Use default annotation border width." },
      { name: "_FPDFAnnot_SetBorder", fallback: "Skip custom border serialization on export." },
    ],
  },
  core: {
    module: "vellum_core.wasm",
    requiredRuntime: ["HEAPU8", "UTF8ToString"],
    required: [
      "_malloc",
      "_free",
      "_vellum_rs_version",
      "_vellum_rs_free_string",
      "_vellum_rs_store_create",
      "_vellum_rs_store_destroy",
      "_vellum_rs_store_add_json",
      "_vellum_rs_store_append_pages",
      "_vellum_rs_store_remove",
      "_vellum_rs_store_update_json",
      "_vellum_rs_store_clear",
      "_vellum_rs_store_undo",
      "_vellum_rs_store_redo",
      "_vellum_rs_store_can_undo",
      "_vellum_rs_store_can_redo",
      "_vellum_rs_store_import_xfdf",
      "_vellum_rs_store_export_json",
      "_vellum_rs_store_export_xfdf",
      "_vellum_rs_index_create",
      "_vellum_rs_index_destroy",
      "_vellum_rs_index_clear",
      "_vellum_rs_index_set_page",
      "_vellum_rs_index_search_json",
      "_vellum_rs_verify_pdf_signatures",
      "_vellum_rs_validate_pdf_compliance",
      "_vellum_rs_redact_content_stream",
    ],
    optional: [
      {
        name: "_vellum_rs_free_bytes",
        fallback: "Disable Rust-accelerated binary encryption/LUT helpers.",
      },
      {
        name: "_vellum_rs_store_remap_delete_page",
        fallback: "Skip automatic store remap on page delete.",
      },
      {
        name: "_vellum_rs_store_remap_move_page",
        fallback: "Skip automatic store remap on page reorder.",
      },
      {
        name: "_vellum_rs_store_remap_rotate_page",
        fallback: "Keep existing normalized annotation rects.",
      },
      {
        name: "_vellum_rs_store_import_xfdf_with_page_sizes",
        fallback: "Fall back to _vellum_rs_store_import_xfdf.",
      },
      {
        name: "_vellum_rs_store_export_xfdf_with_page_sizes",
        fallback: "Fall back to _vellum_rs_store_export_xfdf.",
      },
      {
        name: "_vellum_rs_verify_pdf_signatures_with_options",
        fallback: "Fall back to _vellum_rs_verify_pdf_signatures.",
      },
      {
        name: "_vellum_rs_analyze_pdf_gc_json",
        fallback: "Use TypeScript GC stream deduplication.",
      },
      { name: "_vellum_rs_encrypt_rc4", fallback: "Use pure TypeScript RC4 fallback." },
      {
        name: "_vellum_rs_encrypt_aes_cbc",
        fallback: "Use WebCrypto / TypeScript AES-CBC fallback.",
      },
      { name: "_vellum_rs_diff_rgba_json", fallback: "Use TypeScript pixel diff fallback." },
      { name: "_vellum_rs_diff_text_lines_json", fallback: "Use TypeScript line diff fallback." },
      {
        name: "_vellum_rs_redact_type3_pages_batch",
        fallback: "Use TypeScript batch Type 3 content-stream redactor.",
      },
      {
        name: "_vellum_rs_scrub_pages_tree_resources",
        fallback: "Use TypeScript /Pages /Resources scrubber.",
      },
    ],
  },
};

function checkExports(mod, spec) {
  const missingRequired = [];
  const missingOptional = [];
  if (!mod || typeof mod !== "object") {
    return {
      module: spec.module,
      status: "fail",
      missingRequired: [...spec.required, ...spec.requiredRuntime],
      missingOptional: [],
      smokeOk: false,
      smokeError: "Module object unavailable.",
    };
  }
  for (const prop of spec.requiredRuntime) {
    if (mod[prop] === undefined || mod[prop] === null) {
      missingRequired.push(prop);
    }
  }
  for (const sym of spec.required) {
    if (typeof mod[sym] !== "function") {
      missingRequired.push(sym);
    }
  }
  for (const entry of spec.optional) {
    if (typeof mod[entry.name] !== "function") {
      missingOptional.push(entry);
    }
  }
  return {
    module: spec.module,
    status: missingRequired.length > 0 ? "fail" : missingOptional.length > 0 ? "degraded" : "pass",
    missingRequired,
    missingOptional,
    smokeOk: true,
    smokeError: null,
  };
}

export function probePdfiumModule(mod) {
  const result = checkExports(mod, WASM_ABI_SPEC.pdfium);
  if (result.missingRequired.length > 0) {
    result.smokeOk = false;
    result.smokeError = "Skipped smoke call due to missing required exports.";
    return result;
  }
  try {
    mod._FPDF_InitLibrary();
    const lastErr = mod._FPDF_GetLastError();
    if (typeof lastErr !== "number") {
      throw new Error("FPDF_GetLastError did not return a numeric status.");
    }
    const ptr = mod._malloc(16);
    if (typeof ptr !== "number" || ptr <= 0) {
      throw new Error("malloc returned invalid pointer.");
    }
    mod._free(ptr);
  } catch (err) {
    result.smokeOk = false;
    result.smokeError = err instanceof Error ? err.message : String(err);
    result.status = "fail";
  }
  return result;
}

export function probeCoreModule(mod) {
  const result = checkExports(mod, WASM_ABI_SPEC.core);
  if (result.missingRequired.length > 0) {
    result.smokeOk = false;
    result.smokeError = "Skipped smoke call due to missing required exports.";
    return result;
  }
  let store = 0;
  let index = 0;
  try {
    const versionPtr = mod._vellum_rs_version();
    if (typeof versionPtr !== "number" || versionPtr <= 0) {
      throw new Error("vellum_rs_version returned null pointer.");
    }
    const version = mod.UTF8ToString(versionPtr);
    mod._vellum_rs_free_string(versionPtr);
    if (typeof version !== "string" || version.trim().length === 0) {
      throw new Error("vellum_rs_version returned empty string.");
    }
    store = mod._vellum_rs_store_create();
    if (!store) throw new Error("vellum_rs_store_create returned null handle.");
    const canUndo = mod._vellum_rs_store_can_undo(store);
    if (canUndo !== 0) throw new Error("Fresh store reported non-zero can_undo.");
    mod._vellum_rs_store_destroy(store);
    store = 0;

    index = mod._vellum_rs_index_create();
    if (!index) throw new Error("vellum_rs_index_create returned null handle.");
    mod._vellum_rs_index_clear(index);
    mod._vellum_rs_index_destroy(index);
    index = 0;
  } catch (err) {
    result.smokeOk = false;
    result.smokeError = err instanceof Error ? err.message : String(err);
    result.status = "fail";
  } finally {
    if (store) mod._vellum_rs_store_destroy(store);
    if (index) mod._vellum_rs_index_destroy(index);
  }
  return result;
}

async function loadAndProbeInWorker(wasmDir) {
  // Prebuilt pdfium.mjs wraps CJS pdfium.js whose Node branch calls require/__dirname/__filename.
  const pdfiumEntry = join(wasmDir, "pdfium.mjs");
  globalThis.require = createRequire(pathToFileURL(pdfiumEntry).href);
  globalThis.__dirname = wasmDir;
  globalThis.__filename = pdfiumEntry;

  const pdfiumWasmBytes = readFileSync(resolve(wasmDir, "pdfium.wasm"));
  const coreWasmBytes = readFileSync(resolve(wasmDir, "vellum_core.wasm"));
  const pdfiumFactory = (await import(pathToFileURL(pdfiumEntry).href)).default;
  const coreFactory = (await import(pathToFileURL(resolve(wasmDir, "vellum_core.mjs")).href))
    .default;

  const pdfium = await new Promise((res, rej) => {
    const cfg = {
      wasmBinary: pdfiumWasmBytes,
      locateFile: (f) => resolve(wasmDir, f),
      onRuntimeInitialized: () => res(cfg),
      onAbort: (r) => rej(new Error(String(r))),
    };
    Promise.resolve(pdfiumFactory(cfg)).catch(rej);
  });

  const coreCompiled = await WebAssembly.compile(coreWasmBytes);
  const core = await coreFactory({
    locateFile: (f) => resolve(wasmDir, f),
    instantiateWasm: (imports, receive) =>
      receive(new WebAssembly.Instance(coreCompiled, imports), coreCompiled),
  });

  return {
    pdfium: probePdfiumModule(pdfium),
    core: probeCoreModule(core),
  };
}

export function runWorkerProbe(wasmDir) {
  return new Promise((resolvePromise, rejectPromise) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { wasmDir, vellumAbiProbe: true },
    });
    let settled = false;
    worker.once("message", (msg) => {
      settled = true;
      void worker.terminate();
      if (msg?.error) rejectPromise(new Error(msg.error));
      else resolvePromise(msg);
    });
    worker.once("error", (err) => {
      settled = true;
      void worker.terminate();
      rejectPromise(err);
    });
    worker.once("exit", (code) => {
      if (!settled && code !== 0) {
        rejectPromise(new Error(`ABI probe worker exited with code ${code}`));
      }
    });
  });
}

function toPrivacySafeSummary(modules) {
  return modules.map((m) => ({
    module: m.module,
    status: m.status,
    requiredMissingCount: m.missingRequired.length,
    optionalMissingCount: m.missingOptional.length,
    smokeOk: m.smokeOk,
  }));
}

function parseArgs(argv) {
  const opts = {
    wasmDir: resolve(process.cwd(), "packages/core/assets/wasm"),
    requireArtifacts: false,
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--wasm-dir" && argv[i + 1]) {
      opts.wasmDir = resolve(argv[i + 1]);
      i += 1;
    } else if (arg === "--require-artifacts") {
      opts.requireArtifacts = true;
    } else if (arg === "--json") {
      opts.json = true;
    }
  }
  return opts;
}

function reportMissingArtifacts(opts) {
  const status = opts.requireArtifacts ? "fail" : "skipped";
  const summary = {
    status,
    reason: "artifacts_not_built",
    modules: [
      { module: "pdfium.wasm", status },
      { module: "vellum_core.wasm", status },
    ],
  };
  if (opts.json) console.log(JSON.stringify(summary, null, 2));
  else console.log(`[worker-wasm-abi] ${status.toUpperCase()} (${summary.reason})`);
  process.exit(opts.requireArtifacts ? 1 : 0);
}

function reportProbeResult(opts, safeModules) {
  const failed = safeModules.some((m) => m.status === "fail");
  const degraded = safeModules.some((m) => m.status === "degraded");
  const status = failed ? "fail" : degraded ? "degraded" : "pass";
  if (opts.json) {
    console.log(JSON.stringify({ status, modules: safeModules }, null, 2));
    return failed;
  }
  for (const m of safeModules) {
    const smoke = m.smokeOk ? "ok" : "fail";
    console.log(
      `[worker-wasm-abi] ${m.module}: ${m.status.toUpperCase()} (requiredMissing=${m.requiredMissingCount}, optionalMissing=${m.optionalMissingCount}, smoke=${smoke})`,
    );
  }
  return failed;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const requiredFiles = ["pdfium.mjs", "pdfium.wasm", "vellum_core.mjs", "vellum_core.wasm"];
  const allPresent = requiredFiles.every((f) => existsSync(resolve(opts.wasmDir, f)));
  if (!allPresent) {
    reportMissingArtifacts(opts);
  }
  const probe = await runWorkerProbe(opts.wasmDir);
  const failed = reportProbeResult(opts, toPrivacySafeSummary([probe.pdfium, probe.core]));
  process.exit(failed ? 1 : 0);
}

if (!isMainThread && workerData?.vellumAbiProbe === true && parentPort) {
  loadAndProbeInWorker(workerData.wasmDir)
    .then((result) => parentPort?.postMessage(result))
    .catch((err) =>
      parentPort?.postMessage({ error: err instanceof Error ? err.message : String(err) }),
    );
} else if (
  isMainThread &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((err) => {
    console.error(`[worker-wasm-abi] FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}

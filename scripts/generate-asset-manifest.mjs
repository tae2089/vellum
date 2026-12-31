import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export const REQUIRED_WASM_MANIFEST_PATHS = Object.freeze([
  "wasm/pdfium.mjs",
  "wasm/pdfium.wasm",
  "wasm/vellum_core.mjs",
  "wasm/vellum_core.wasm",
  "wasm/rhwp.js",
  "wasm/rhwp_bg.wasm",
]);

export function buildAssetManifest(wasmDir, sdkVersion = "0.4.0") {
  if (!existsSync(wasmDir)) return { schemaVersion: 1, sdkVersion, assets: [] };
  const files = readdirSync(wasmDir)
    .filter((f) => !f.startsWith(".") && /\.(wasm|js|mjs)$/.test(f))
    .sort();
  const assets = files.map((file) => {
    const bytes = readFileSync(join(wasmDir, file));
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const source = file.startsWith("rhwp")
      ? "@rhwp/core"
      : file.startsWith("vellum")
        ? "crates/vellum-wasm"
        : "pdfium-binaries";
    return { path: `wasm/${file}`, source, sizeBytes: bytes.byteLength, sha256 };
  });
  return { schemaVersion: 1, sdkVersion, assets };
}

function validateAssetEntry(asset, byPath, errors) {
  const assetPath = typeof asset?.path === "string" ? asset.path : "";
  if (!assetPath || isAbsolute(assetPath)) {
    errors.push("Asset entry must use a relative path.");
    return;
  }
  if (byPath.has(assetPath)) {
    errors.push(`Duplicate asset entry: ${assetPath}`);
    return;
  }
  byPath.set(assetPath, asset);
  if (!Number.isInteger(asset.sizeBytes) || asset.sizeBytes <= 0) {
    errors.push(`Asset entry has empty or invalid sizeBytes: ${assetPath}`);
  }
  if (typeof asset.sha256 !== "string" || !SHA256_HEX_RE.test(asset.sha256)) {
    errors.push(`Asset entry has invalid sha256 digest: ${assetPath}`);
  }
}

export function validateAssetManifest(manifest, requiredPaths = REQUIRED_WASM_MANIFEST_PATHS) {
  const errors = [];
  const assets = Array.isArray(manifest?.assets) ? manifest.assets : [];
  if (assets.length === 0) {
    return ["Missing WASM build artifacts: asset manifest is empty."];
  }

  const byPath = new Map();
  for (const asset of assets) {
    validateAssetEntry(asset, byPath, errors);
  }

  for (const req of requiredPaths) {
    if (!byPath.has(req)) {
      errors.push(`Missing required WASM asset: ${req}`);
    }
  }
  return errors;
}

function readArgValue(argv, flag) {
  const idx = argv.indexOf(flag);
  if (idx >= 0 && argv[idx + 1] !== undefined) return argv[idx + 1];
  return undefined;
}

function runCli(argv) {
  const root = process.cwd();
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const wasmDir = readArgValue(argv, "--wasm-dir") ?? join(root, "packages/core/assets/wasm");
  if (!existsSync(wasmDir)) {
    console.error("[asset-manifest] Missing WASM asset directory.");
    process.exit(1);
  }
  const manifest = buildAssetManifest(wasmDir, pkg.version ?? "0.4.0");
  const errors = validateAssetManifest(manifest);
  if (errors.length > 0) {
    console.error(`[asset-manifest] FAILED with ${errors.length} error(s):`);
    for (const err of errors) console.error(`  - ${err}`);
    process.exit(1);
  }
  const outPath = readArgValue(argv, "--out");
  const json = `${JSON.stringify(manifest, null, 2)}\n`;
  if (outPath) {
    writeFileSync(outPath, json, "utf8");
    console.error(`[asset-manifest] PASSED (${manifest.assets.length} assets verified).`);
  } else {
    process.stdout.write(json);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(process.argv.slice(2));
}

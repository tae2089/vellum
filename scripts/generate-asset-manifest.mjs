import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function buildAssetManifest(wasmDir, sdkVersion = "0.2.0") {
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

if (import.meta.url === `file://${process.argv[1]}`) {
  const root = process.cwd();
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const wasmDir = join(root, "packages/core/assets/wasm");
  const manifest = buildAssetManifest(wasmDir, pkg.version ?? "0.2.0");
  const outIdx = process.argv.indexOf("--out");
  const json = `${JSON.stringify(manifest, null, 2)}\n`;
  if (outIdx >= 0 && process.argv[outIdx + 1]) {
    writeFileSync(process.argv[outIdx + 1], json, "utf8");
  } else {
    process.stdout.write(json);
  }
}

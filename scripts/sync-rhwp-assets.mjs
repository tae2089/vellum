import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC_DIR = join(ROOT, "node_modules/@rhwp/core");
const FILES = ["rhwp.js", "rhwp_bg.wasm"];
const TARGET_DIRS = [
  join(ROOT, "packages/core/assets/wasm"),
  join(ROOT, "apps/demo-react/public/vellum-assets/wasm"),
  join(ROOT, "apps/demo-vue/public/vellum-assets/wasm"),
];

if (!existsSync(SRC_DIR)) {
  console.error("[sync-rhwp] @rhwp/core not found in node_modules. Run `pnpm install` first.");
  process.exit(1);
}

for (const targetDir of TARGET_DIRS) {
  mkdirSync(targetDir, { recursive: true });
  for (const file of FILES) {
    const src = join(SRC_DIR, file);
    if (!existsSync(src)) {
      console.error(`[sync-rhwp] Missing expected file: ${src}`);
      process.exit(1);
    }
    copyFileSync(src, join(targetDir, file));
  }
}

console.log(`[sync-rhwp] Copied ${FILES.join(", ")} into ${TARGET_DIRS.length} wasm directories.`);

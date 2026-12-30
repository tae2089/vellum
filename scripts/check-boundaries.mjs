import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join, relative } from "node:path";
import { sdkPackages, wrappers } from "./sdk-packages.mjs";

const ROOT = process.cwd();
const errors = [];
const warnings = [];

function walkFiles(dir, predicate) {
  if (!existsSync(dir)) return [];
  const results = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist" || entry === ".cache") continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      results.push(...walkFiles(full, predicate));
    } else if (predicate(full)) {
      results.push(full);
    }
  }
  return results;
}

function rel(filePath) {
  return relative(ROOT, filePath);
}

function checkRegexInFiles(ruleName, files, patterns) {
  for (const file of files) {
    const content = readFileSync(file, "utf8");
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (const { regex, label } of patterns) {
        if (regex.test(line)) {
          errors.push(`[${ruleName}] ${rel(file)}:${i + 1} — forbidden ${label}`);
        }
      }
    }
  }
}

// Rule 1: crates/vellum-core must not depend on DOM/JS/wasm-bindgen
console.log("[check] Rule 1: crates/vellum-core no DOM/JS/wasm-bindgen dependencies");
const coreRustFiles = [
  join(ROOT, "crates/vellum-core/Cargo.toml"),
  ...walkFiles(join(ROOT, "crates/vellum-core/src"), (f) => f.endsWith(".rs")),
].filter((f) => existsSync(f));

checkRegexInFiles("rust-core-no-dom", coreRustFiles, [
  { regex: /\bweb[-_]sys\b/, label: "web-sys/web_sys" },
  { regex: /\bjs[-_]sys\b/, label: "js-sys/js_sys" },
  { regex: /\bwasm[-_]bindgen\b/, label: "wasm-bindgen/wasm_bindgen" },
]);

// Rule 2: packages/core must not depend on or import UI frameworks / UI packages
console.log("[check] Rule 2: packages/core no UI framework dependencies or imports");
const corePkgJsonPath = join(ROOT, "packages/core/package.json");
const forbiddenUiPkgs = [
  "lit",
  "react",
  "react-dom",
  "vue",
  "@angular/core",
  "svelte",
  "@vellum-sdk/ui",
  ...wrappers.map((name) => `@vellum-sdk/${name}`),
];

if (existsSync(corePkgJsonPath)) {
  const pkg = JSON.parse(readFileSync(corePkgJsonPath, "utf8"));
  for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
    const deps = pkg[field] ?? {};
    for (const depName of Object.keys(deps)) {
      if (forbiddenUiPkgs.includes(depName)) {
        errors.push(`[core-no-ui] ${rel(corePkgJsonPath)} — forbidden ${field} entry "${depName}"`);
      }
    }
  }
}

const coreSourceFiles = walkFiles(join(ROOT, "packages/core/src"), (f) =>
  /\.(ts|tsx|js|mjs|svelte)$/.test(f),
);
const uiImportPattern =
  /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["'](?:lit|react|react-dom|vue|@angular|svelte|@vellum-sdk\/(?:ui|react|vue|angular|svelte))(?:\/[^"']*)?["']/;
checkRegexInFiles("core-no-ui", coreSourceFiles, [
  { regex: uiImportPattern, label: "UI framework import" },
]);

// Rule 3: packages/{ui,react,vue,angular,svelte} must not reference WASM/PDFium symbols directly
console.log(
  "[check] Rule 3: packages/{ui,react,vue,angular,svelte} no direct WASM or PDFium references",
);
const uiPackageDirs = ["ui", ...wrappers];
const uiSourceFiles = uiPackageDirs.flatMap((pkg) =>
  walkFiles(join(ROOT, `packages/${pkg}/src`), (f) => /\.(ts|tsx|js|mjs|svelte)$/.test(f)),
);
checkRegexInFiles("ui-no-direct-wasm", uiSourceFiles, [
  { regex: /vellum_engine/, label: "vellum_engine reference" },
  { regex: /vellum_core\.mjs/, label: "vellum_core.mjs reference" },
  { regex: /pdfium\.js/, label: "pdfium.js reference" },
  { regex: /rhwp\.js/, label: "rhwp.js reference" },
  { regex: /rhwp_bg\.wasm/, label: "rhwp_bg.wasm reference" },
  { regex: /_vellum_/, label: "_vellum_ WASM symbol" },
  { regex: /\bFPDF_/, label: "FPDF_ PDFium symbol" },
]);

// Rule 4: packages/{react,vue,angular,svelte} must stay thin wrappers
console.log("[check] Rule 4: packages/{react,vue,angular,svelte} thin-wrapper constraint");
const wrapperSourceFiles = wrappers.flatMap((pkg) =>
  walkFiles(join(ROOT, `packages/${pkg}/src`), (f) => /\.(ts|tsx|js|mjs|svelte)$/.test(f)),
);
checkRegexInFiles("wrapper-thin", wrapperSourceFiles, [
  { regex: /\bnew\s+Worker\b/, label: "direct Worker instantiation" },
  { regex: /\bIntersectionObserver\b/, label: "direct IntersectionObserver usage" },
  { regex: /getContext\s*\(\s*["']2d["']\s*\)/, label: "direct 2D canvas rendering" },
]);

// Rule 5: Dedicated Web Worker WASM isolation check
console.log("[check] Rule 5: packages/core Worker WASM isolation");
const workerDir = join(ROOT, "packages/core/src/worker");
if (existsSync(workerDir)) {
  const nonWorkerCoreFiles = coreSourceFiles.filter(
    (f) => !rel(f).startsWith("packages/core/src/worker/"),
  );
  checkRegexInFiles("core-worker-wasm-isolation", nonWorkerCoreFiles, [
    { regex: /vellum_engine\.mjs/, label: "vellum_engine.mjs outside worker/" },
    { regex: /vellum_core\.mjs/, label: "vellum_core.mjs outside worker/" },
    { regex: /pdfium\.js/, label: "pdfium.js outside worker/" },
    { regex: /rhwp\.js/, label: "rhwp.js outside worker/" },
    { regex: /rhwp_bg\.wasm/, label: "rhwp_bg.wasm outside worker/" },
  ]);
} else {
  warnings.push(
    "[warn] Phase 1 pending: Dedicated Web Worker bridge (packages/core/src/worker/) not yet created; main-thread WASM isolation will be enforced once introduced.",
  );
}

// Rule 6: Language-specific file naming conventions
console.log("[check] Rule 6: File naming conventions (TS/JS: kebab-case, Rust/C++: snake_case)");
const kebabCaseRegex = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const snakeCaseRegex = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;

function collectSubdirFiles(parentDir, subDirName, predicate) {
  if (!existsSync(parentDir)) return [];
  const results = [];
  for (const entry of readdirSync(parentDir)) {
    const target = subDirName ? join(parentDir, entry, subDirName) : join(parentDir, entry);
    if (existsSync(target) && statSync(target).isDirectory()) {
      results.push(...walkFiles(target, predicate));
    }
  }
  return results;
}

const isTsJsFile = (f) => /\.(ts|tsx|js|mjs|svelte)$/.test(f);
const isRustFile = (f) => f.endsWith(".rs");
const isNativeFile = (f) => /\.(cpp|cc|h|hpp)$/.test(f);

const tsJsSourceFiles = [
  ...collectSubdirFiles(join(ROOT, "packages"), "src", isTsJsFile),
  ...collectSubdirFiles(join(ROOT, "apps"), "src", isTsJsFile),
  ...walkFiles(join(ROOT, "scripts"), (f) => /\.(js|mjs)$/.test(f)),
  ...walkFiles(join(ROOT, "tools/wrapper-generator"), isTsJsFile),
];

const rustSourceFiles = collectSubdirFiles(join(ROOT, "crates"), "src", isRustFile);
const nativeSourceFiles = walkFiles(join(ROOT, "native"), isNativeFile);

for (const file of tsJsSourceFiles) {
  const stem = basename(file, extname(file)).replace(/\.(test|spec|svelte\.d)$/, "");
  if (!kebabCaseRegex.test(stem)) {
    errors.push(`[file-naming-ts] ${rel(file)} — filename stem "${stem}" must be kebab-case`);
  }
}

for (const file of [...rustSourceFiles, ...nativeSourceFiles]) {
  const stem = basename(file, extname(file));
  if (!snakeCaseRegex.test(stem)) {
    errors.push(`[file-naming-native] ${rel(file)} — filename stem "${stem}" must be snake_case`);
  }
}

// Rule 7: Maximum source file line limit
const MAX_FILE_LINES = 400;
console.log(`[check] Rule 7: Max source file size (<= ${MAX_FILE_LINES} lines)`);
const allCheckedSourceFiles = [...rustSourceFiles, ...tsJsSourceFiles, ...nativeSourceFiles];
for (const file of allCheckedSourceFiles) {
  const content = readFileSync(file, "utf8");
  const lineCount = content.split("\n").length - Number(content === "" || content.endsWith("\n"));
  if (lineCount > MAX_FILE_LINES) {
    errors.push(
      `[max-file-lines] ${rel(file)} has ${lineCount} lines (limit: ${MAX_FILE_LINES}); split into smaller modules`,
    );
  }
}

// Rule 8: Forbid TextDecoder("latin1") in packages/core/src outside pdf-raw-latin1.ts (#653)
console.log('[check] Rule 8: No TextDecoder("latin1") outside pdf-raw-latin1.ts');
const nonRawLatin1CoreFiles = coreSourceFiles.filter(
  (f) => rel(f) !== "packages/core/src/pdf-raw-latin1.ts",
);
checkRegexInFiles("no-lossy-latin1-decoder", nonRawLatin1CoreFiles, [
  {
    regex: /new\s+TextDecoder\s*\(\s*["']latin1["']\s*\)/i,
    label: 'TextDecoder("latin1") (use decodeRawLatin1 from pdf-raw-latin1.ts)',
  },
]);

// Rule 9: Forbid dynamic code execution & raw HTML injection sinks (#1042)
console.log("[check] Rule 9: No eval / new Function / unsafeHTML / innerHTML in package sources");
const allRuntimeSrcFiles = sdkPackages.flatMap((pkg) =>
  walkFiles(join(ROOT, `packages/${pkg}/src`), (f) => /\.(ts|tsx|js|mjs|svelte)$/.test(f)),
);
checkRegexInFiles("no-xss-eval-sinks", allRuntimeSrcFiles, [
  { regex: /\beval\s*\(/, label: "eval()" },
  { regex: /\bnew\s+Function\s*\(/, label: "new Function()" },
  { regex: /\bunsafeHTML\b/, label: "unsafeHTML" },
  { regex: /\.innerHTML\s*=/, label: "innerHTML assignment" },
]);

for (const w of warnings) {
  console.warn(w);
}

if (errors.length > 0) {
  console.error(`\n[check-boundaries] FAILED with ${errors.length} violation(s):`);
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log("[check-boundaries] PASSED (all active architecture boundary rules satisfied).");

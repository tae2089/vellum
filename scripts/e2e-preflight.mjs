#!/usr/bin/env node
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const SUPPORTED_BROWSERS = ["chromium", "webkit", "firefox"];

export const REQUIRED_BUILD_OUTPUTS = [
  "packages/core/dist/index.js",
  "packages/ui/dist/index.js",
  "packages/react/dist/index.js",
  "packages/vue/dist/index.js",
  "apps/demo-react/dist/index.html",
  "apps/demo-vue/dist/index.html",
];

export const REQUIRED_DUAL_WASM_FILES = [
  "pdfium.js",
  "pdfium.mjs",
  "pdfium.wasm",
  "vellum_core.mjs",
  "vellum_core.wasm",
];

export const OPTIONAL_HWP_WASM_FILES = ["rhwp.js", "rhwp_bg.wasm"];

const WASM_DIR = "packages/core/assets/wasm";

function isNonEmptyFile(filePath) {
  if (!existsSync(filePath)) return false;
  try {
    const stat = statSync(filePath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

export function normalizeBrowsers(input) {
  const raw = Array.isArray(input) ? input : String(input ?? "").split(",");
  const cleaned = raw.map((b) => b.trim().toLowerCase()).filter(Boolean);
  if (cleaned.length === 0) return [...SUPPORTED_BROWSERS];
  const unique = [];
  for (const name of cleaned) {
    if (!SUPPORTED_BROWSERS.includes(name)) {
      throw new Error(
        `Unsupported browser "${name}". Expected one of: ${SUPPORTED_BROWSERS.join(", ")}`,
      );
    }
    if (!unique.includes(name)) unique.push(name);
  }
  return unique;
}

function applyPreflightArg(options, arg, readNext) {
  if (arg === "--require-hwp") {
    options.requireHwp = true;
  } else if (arg === "--json") {
    options.json = true;
  } else if (arg.startsWith("--browsers=") || arg.startsWith("--browser=")) {
    options.browsers = normalizeBrowsers(arg.slice(arg.indexOf("=") + 1));
  } else if (arg === "--browsers" || arg === "--browser") {
    const next = readNext();
    if (next) options.browsers = normalizeBrowsers(next);
  } else if (arg.startsWith("--project=")) {
    const project = arg.slice("--project=".length).toLowerCase();
    if (SUPPORTED_BROWSERS.includes(project)) options.browsers = [project];
  } else if (arg.startsWith("--root=")) {
    options.rootDir = resolve(arg.slice("--root=".length));
  } else if (arg === "--root") {
    const next = readNext();
    if (next) options.rootDir = resolve(next);
  }
}

export function parsePreflightArgs(argv) {
  const options = {
    browsers: [...SUPPORTED_BROWSERS],
    requireHwp: false,
    json: false,
    rootDir: process.cwd(),
  };

  for (let i = 0; i < argv.length; i++) {
    applyPreflightArg(options, argv[i], () => argv[++i]);
  }
  return options;
}

async function defaultBrowserProbe(browserName) {
  try {
    const pw = await import("@playwright/test");
    const browserType = pw[browserName];
    if (!browserType || typeof browserType.executablePath !== "function") {
      return { ok: false, path: "" };
    }
    const executablePath = browserType.executablePath();
    return { ok: isNonEmptyFile(executablePath), path: executablePath };
  } catch {
    return { ok: false, path: "@playwright/test" };
  }
}

function collectFileChecks(rootDir) {
  const checks = [];
  checks.push({
    id: "deps:playwright",
    category: "dependencies",
    label: "Workspace Playwright package",
    ok: isNonEmptyFile(resolve(rootDir, "node_modules/@playwright/test/package.json")),
    required: true,
    path: "node_modules/@playwright/test/package.json",
    recoveryCommand: "pnpm install",
  });

  for (const relPath of REQUIRED_BUILD_OUTPUTS) {
    checks.push({
      id: `build:${relPath}`,
      category: "build",
      label: `Built output ${relPath}`,
      ok: isNonEmptyFile(resolve(rootDir, relPath)),
      required: true,
      path: relPath,
      recoveryCommand: "pnpm build:all",
    });
  }

  for (const file of REQUIRED_DUAL_WASM_FILES) {
    const relPath = `${WASM_DIR}/${file}`;
    checks.push({
      id: `wasm:${file}`,
      category: "wasm",
      label: `Dual-WASM asset ${file}`,
      ok: isNonEmptyFile(resolve(rootDir, relPath)),
      required: true,
      path: relPath,
      recoveryCommand: "pnpm build:wasm:docker",
    });
  }

  return checks;
}

function collectHwpChecks(rootDir, requireHwp) {
  return OPTIONAL_HWP_WASM_FILES.map((file) => {
    const relPath = `${WASM_DIR}/${file}`;
    return {
      id: `hwp:${file}`,
      category: "hwp",
      label: `Optional HWP asset ${file}`,
      ok: isNonEmptyFile(resolve(rootDir, relPath)),
      required: requireHwp,
      path: relPath,
      recoveryCommand: "pnpm sync:rhwp",
    };
  });
}

export async function runE2ePreflight(options = {}) {
  const rootDir = resolve(options.rootDir ?? process.cwd());
  const browsers = normalizeBrowsers(options.browsers ?? SUPPORTED_BROWSERS);
  const requireHwp = Boolean(options.requireHwp);
  const browserProbe = options.browserProbe ?? defaultBrowserProbe;

  const checks = [...collectFileChecks(rootDir), ...collectHwpChecks(rootDir, requireHwp)];

  for (const browser of browsers) {
    const probe = await browserProbe(browser, rootDir);
    checks.push({
      id: `browser:${browser}`,
      category: "browser",
      label: `Playwright browser ${browser}`,
      ok: Boolean(probe?.ok),
      required: true,
      path: probe?.path ?? browser,
      recoveryCommand: `pnpm exec playwright install ${browser}`,
    });
  }

  const missing = checks.filter((c) => c.required && !c.ok);
  const optionalMissing = checks.filter((c) => !c.required && !c.ok);
  const recoveryCommands = [...new Set(missing.map((c) => c.recoveryCommand))];

  return {
    ok: missing.length === 0,
    mode: missing.length === 0 ? "ready" : "missing",
    browsers,
    checks,
    missing,
    optionalMissing,
    recoveryCommands,
  };
}

export function formatPreflightReport(result) {
  const lines = [];
  if (result.ok) {
    lines.push(`[e2e-preflight] READY (${result.browsers.join(", ")})`);
  } else {
    lines.push(`[e2e-preflight] NOT READY (${result.missing.length} required item(s) missing)`);
    lines.push("Missing required items:");
    for (const item of result.missing) {
      lines.push(`  - [${item.category}] ${item.label} (${item.path})`);
    }
    lines.push("Recovery commands (run manually; preflight never auto-installs or publishes):");
    for (const cmd of result.recoveryCommands) {
      lines.push(`  $ ${cmd}`);
    }
  }
  if (result.optionalMissing.length > 0) {
    lines.push("Optional items missing:");
    for (const item of result.optionalMissing) {
      lines.push(`  - [${item.category}] ${item.label} -> ${item.recoveryCommand}`);
    }
  }
  return lines.join("\n");
}

async function main() {
  const options = parsePreflightArgs(process.argv.slice(2));
  const result = await runE2ePreflight(options);
  if (options.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    const out = result.ok ? process.stdout : process.stderr;
    out.write(`${formatPreflightReport(result)}\n`);
  }
  process.exit(result.ok ? 0 : 1);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  main().catch((error) => {
    process.stderr.write(
      `[e2e-preflight] FAILED: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  });
}

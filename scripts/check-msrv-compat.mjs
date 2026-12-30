#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parse as parseToml } from "smol-toml";

const EDITION_MIN_RUST = {
  2015: "1.0.0",
  2018: "1.31.0",
  2021: "1.56.0",
  2024: "1.85.0",
};
const CARGO_RUST_VERSION = /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){0,2}$/;

export function parseSemver(version) {
  if (typeof version !== "string") return null;
  const trimmed = version.trim();
  const match = trimmed.match(/^(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!match) return /^\d+$/.test(trimmed) ? [Number(trimmed), 0, 0] : null;
  return [Number(match[1]), Number(match[2]), Number(match[3] ?? "0")];
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i += 1) {
    const diff = pa[i] - pb[i];
    if (diff !== 0) return diff;
  }
  return 0;
}

function readPinnedRustVersion(toolchainPath) {
  const raw = JSON.parse(readFileSync(toolchainPath, "utf8"));
  if (typeof raw.rustVersion !== "string" || !parseSemver(raw.rustVersion)) {
    throw new Error(`Invalid rustVersion in ${toolchainPath}`);
  }
  return raw.rustVersion.trim();
}

function readWorkspaceRequirements(cargoTomlPath, errors) {
  const text = readFileSync(cargoTomlPath, "utf8");
  let manifest;
  try {
    manifest = parseToml(text);
  } catch (err) {
    const detail = err instanceof Error ? err.message.split("\n")[0] : String(err);
    errors.push({
      code: "CARGO_TOML_INVALID",
      message: `Cannot parse ${cargoTomlPath}: ${detail}`,
    });
    return { edition: null, rustVersion: null };
  }
  const workspacePackage = manifest.workspace?.package;
  const requirements = workspacePackage ?? manifest.package ?? {};
  const edition = typeof requirements.edition === "string" ? requirements.edition : null;
  const rawVersion = requirements["rust-version"];
  // Cargo metadata resolves inherited versions when checking an individual package manifest.
  if (rawVersion === undefined || (!workspacePackage && rawVersion?.workspace === true)) {
    return { edition, rustVersion: null };
  }
  if (typeof rawVersion === "string" && CARGO_RUST_VERSION.test(rawVersion.trim())) {
    return { edition, rustVersion: rawVersion.trim() };
  }
  errors.push({
    code: "WORKSPACE_MSRV_INVALID",
    message: `Invalid rust-version in ${cargoTomlPath}; expected a bare Rust version string such as "1.90".`,
  });
  return { edition, rustVersion: null };
}

function loadCargoMetadata(root, metadataPath, offline) {
  if (metadataPath) {
    return JSON.parse(readFileSync(metadataPath, "utf8"));
  }
  const args = ["metadata", "--format-version=1", "--locked"];
  if (offline) args.push("--offline");
  const output = execFileSync("cargo", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 25 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return JSON.parse(output);
}

function collectDependencyMsrvs(metadata, pinnedRust) {
  const packages = Array.isArray(metadata?.packages) ? metadata.packages : [];
  let maxMsrv = null;
  let maxPackage = null;
  const incompatibleDeps = [];

  for (const pkg of packages) {
    const req = pkg?.rust_version;
    if (typeof req !== "string" || !parseSemver(req)) continue;
    if (!maxMsrv || compareSemver(req, maxMsrv) > 0) {
      maxMsrv = req;
      maxPackage = `${pkg.name}@${pkg.version}`;
    }
    if (compareSemver(req, pinnedRust) > 0) {
      incompatibleDeps.push({
        name: pkg.name,
        version: pkg.version,
        requiredRust: req,
      });
    }
  }
  incompatibleDeps.sort((a, b) => compareSemver(b.requiredRust, a.requiredRust));
  return { maxMsrv, maxPackage, incompatibleDeps };
}

function evaluateWorkspaceMsrv(cargoTomlPath, pinnedRust, errors) {
  const ws = readWorkspaceRequirements(cargoTomlPath, errors);
  let maxRequiredRust = null;
  if (ws.edition && EDITION_MIN_RUST[ws.edition]) {
    const minForEdition = EDITION_MIN_RUST[ws.edition];
    maxRequiredRust = minForEdition;
    if (compareSemver(minForEdition, pinnedRust) > 0) {
      errors.push({
        code: "EDITION_INCOMPATIBLE",
        message: `Workspace edition ${ws.edition} requires Rust >= ${minForEdition}, but pinned image has Rust ${pinnedRust}.`,
      });
    }
  }
  if (ws.rustVersion) {
    if (!maxRequiredRust || compareSemver(ws.rustVersion, maxRequiredRust) > 0) {
      maxRequiredRust = ws.rustVersion;
    }
    if (compareSemver(ws.rustVersion, pinnedRust) > 0) {
      errors.push({
        code: "WORKSPACE_MSRV_INCOMPATIBLE",
        message: `Workspace rust-version requires Rust >= ${ws.rustVersion}, but pinned image has Rust ${pinnedRust}.`,
      });
    }
  }
  return maxRequiredRust;
}

function recordIncompatibleDeps(depInfo, pinnedRust, errors) {
  if (depInfo.incompatibleDeps.length === 0) return;
  const top = depInfo.incompatibleDeps
    .slice(0, 5)
    .map((d) => `${d.name}@${d.version} (>= ${d.requiredRust})`)
    .join(", ");
  errors.push({
    code: "DEP_MSRV_INCOMPATIBLE",
    message: `Pinned Rust ${pinnedRust} is older than locked dependency MSRV: ${top}`,
    incompatibleDeps: depInfo.incompatibleDeps,
  });
}

export function checkMsrvCompat(options = {}) {
  const root = options.root ?? process.cwd();
  const toolchainPath = options.toolchain ?? resolve(root, "native/wasm-toolchain.json");
  const cargoTomlPath = options.cargoToml ?? resolve(root, "Cargo.toml");
  const pinnedRust = options.rustVersion ?? readPinnedRustVersion(toolchainPath);
  const errors = [];

  if (!existsSync(cargoTomlPath)) {
    return {
      ok: false,
      pinnedRust,
      maxRequiredRust: null,
      maxPackage: null,
      errors: [{ code: "CARGO_TOML_MISSING", message: `Missing ${cargoTomlPath}` }],
    };
  }

  let maxRequiredRust = evaluateWorkspaceMsrv(cargoTomlPath, pinnedRust, errors);
  let maxPackage = "workspace";

  let metadata;
  try {
    metadata = loadCargoMetadata(root, options.metadataPath ?? null, Boolean(options.offline));
  } catch (err) {
    const detail = err instanceof Error ? err.message.split("\n")[0] : String(err);
    errors.push({
      code: "METADATA_UNAVAILABLE",
      message: `Failed to inspect locked dependency MSRV metadata: ${detail}`,
    });
    return { ok: false, pinnedRust, maxRequiredRust, maxPackage, errors };
  }

  const depInfo = collectDependencyMsrvs(metadata, pinnedRust);
  if (
    depInfo.maxMsrv &&
    (!maxRequiredRust || compareSemver(depInfo.maxMsrv, maxRequiredRust) > 0)
  ) {
    maxRequiredRust = depInfo.maxMsrv;
    maxPackage = depInfo.maxPackage;
  }
  recordIncompatibleDeps(depInfo, pinnedRust, errors);

  return {
    ok: errors.length === 0,
    pinnedRust,
    maxRequiredRust,
    maxPackage,
    incompatibleCount: depInfo.incompatibleDeps.length,
    errors,
  };
}

const VALUE_PATH_FLAGS = {
  "--root": "root",
  "--toolchain": "toolchain",
  "--cargo-toml": "cargoToml",
  "--metadata": "metadataPath",
};

function parseArgs(argv) {
  const opts = {
    root: process.cwd(),
    toolchain: null,
    cargoToml: null,
    metadataPath: null,
    rustVersion: null,
    offline: false,
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    const pathKey = VALUE_PATH_FLAGS[arg];
    if (pathKey && next) {
      opts[pathKey] = resolve(next);
      i += 1;
    } else if (arg === "--rust-version" && next) {
      opts.rustVersion = next;
      i += 1;
    } else if (arg === "--offline") {
      opts.offline = true;
    } else if (arg === "--json") {
      opts.json = true;
    }
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const result = checkMsrvCompat(opts);
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.ok) {
    console.log(
      `[msrv-compat] PASS (pinned Rust ${result.pinnedRust} >= max required ${result.maxRequiredRust ?? "none"} from ${result.maxPackage ?? "workspace"})`,
    );
  } else {
    for (const err of result.errors) {
      console.error(`[msrv-compat] FAIL [${err.code}]: ${err.message}`);
    }
  }
  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}

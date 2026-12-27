#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const SHA256_HEX = /^[0-9a-f]{64}$/;
const IMAGE_DIGEST_RE = /^[a-z0-9./_-]+:[A-Za-z0-9._-]+@sha256:[0-9a-f]{64}$/;

const VALUE_FLAGS = {
  "--root": "root",
  "--toolchain": "toolchain",
  "--dockerfile": "dockerfile",
  "--docker-script": "dockerScript",
  "--build-script": "buildScript",
  "--dependabot": "dependabot",
};

function parseArgs(argv) {
  const opts = {
    root: process.cwd(),
    toolchain: null,
    dockerfile: null,
    dockerScript: null,
    buildScript: null,
    dependabot: null,
    workflows: [],
    requireCiPin: false,
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    const key = VALUE_FLAGS[arg];
    if (key && next) {
      opts[key] = resolve(next);
      i += 1;
    } else if (arg === "--workflow" && next) {
      opts.workflows.push(resolve(next));
      i += 1;
    } else if (arg === "--require-ci-pin") {
      opts.requireCiPin = true;
    } else if (arg === "--json") {
      opts.json = true;
    }
  }
  return opts;
}

function validateToolchainManifest(manifest, errors) {
  if (!manifest || typeof manifest !== "object") {
    errors.push({ code: "TOOLCHAIN_INVALID", message: "Toolchain manifest must be an object." });
    return false;
  }
  const required = ["rustVersion", "rustTarget", "emscriptenVersion", "emsdkBaseImage"];
  for (const key of required) {
    if (typeof manifest[key] !== "string" || !manifest[key].trim()) {
      errors.push({
        code: "TOOLCHAIN_MISSING_FIELD",
        message: `Missing or empty toolchain field: ${key}`,
      });
    }
  }
  if (
    typeof manifest.emsdkBaseImage === "string" &&
    !IMAGE_DIGEST_RE.test(manifest.emsdkBaseImage)
  ) {
    errors.push({
      code: "DOCKER_BASE_NOT_DIGEST_PINNED",
      message: "emsdkBaseImage must be pinned by an immutable @sha256 digest.",
    });
  }
  const pdfium = manifest.pdfium;
  if (!pdfium || typeof pdfium.tag !== "string" || !/^chromium\/\d+$/.test(pdfium.tag)) {
    errors.push({ code: "PDFIUM_TAG_INVALID", message: "pdfium.tag must match chromium/<build>." });
  }
  if (!pdfium || typeof pdfium.sha256 !== "string" || !SHA256_HEX.test(pdfium.sha256)) {
    errors.push({ code: "PDFIUM_SHA_INVALID", message: "pdfium.sha256 must be 64 lowercase hex." });
  }
  return errors.length === 0;
}

function checkDockerfile(text, manifest, errors) {
  const fromMatch = text.match(/^FROM\s+(\S+)/m);
  if (!fromMatch) {
    errors.push({ code: "DOCKERFILE_NO_FROM", message: "Dockerfile.wasm is missing FROM." });
    return;
  }
  const fromRef = fromMatch[1];
  if (!IMAGE_DIGEST_RE.test(fromRef)) {
    errors.push({
      code: "DOCKERFILE_UNPINNED_FROM",
      message: `Dockerfile.wasm FROM must use immutable @sha256 digest (found ${fromRef}).`,
    });
  } else if (fromRef !== manifest.emsdkBaseImage) {
    errors.push({
      code: "DOCKERFILE_BASE_MISMATCH",
      message: `Dockerfile.wasm FROM (${fromRef}) does not match toolchain manifest (${manifest.emsdkBaseImage}).`,
    });
  }
  const checks = [
    ["EMSDK_VERSION", manifest.emscriptenVersion, "DOCKERFILE_EMSDK_MISMATCH"],
    ["RUST_VERSION", manifest.rustVersion, "DOCKERFILE_RUST_MISMATCH"],
    ["RUST_TARGET", manifest.rustTarget, "DOCKERFILE_TARGET_MISMATCH"],
  ];
  for (const [argName, expected, code] of checks) {
    const match = text.match(new RegExp(`^ARG\\s+${argName}=([^\\s]+)`, "m"));
    if (!match || match[1] !== expected) {
      errors.push({
        code,
        message: `Dockerfile.wasm ARG ${argName} (${match ? match[1] : "missing"}) != ${expected}.`,
      });
    }
  }
}

function checkDockerScript(text, errors) {
  if (!text.includes("native/wasm-toolchain.json")) {
    errors.push({
      code: "DOCKER_SCRIPT_NO_MANIFEST",
      message: "docker/build-wasm-docker.sh must read native/wasm-toolchain.json.",
    });
  }
  if (/vellum-wasm-builder:latest/.test(text)) {
    errors.push({
      code: "DOCKER_SCRIPT_MUTATES_LATEST",
      message: "docker/build-wasm-docker.sh must not tag or overwrite :latest.",
    });
  }
  if (!text.includes("trap cleanup EXIT")) {
    errors.push({
      code: "DOCKER_SCRIPT_NO_TRAP",
      message: "docker/build-wasm-docker.sh must trap EXIT to clean up run-scoped resources.",
    });
  }
}

function checkBuildScript(text, manifest, errors) {
  if (!text.includes("native/wasm-toolchain.json")) {
    errors.push({
      code: "BUILD_SCRIPT_NO_MANIFEST",
      message: "native/build-wasm.sh must read native/wasm-toolchain.json.",
    });
  }
  if (!/cargo build\s+[^\n]*--locked/.test(text)) {
    errors.push({
      code: "BUILD_SCRIPT_NOT_LOCKED",
      message: "native/build-wasm.sh must invoke cargo build with --locked.",
    });
  }
  const tagMatch = text.match(/^PDFIUM_TAG="([^"]+)"/m);
  const shaMatch = text.match(/^PDFIUM_SHA256="([^"]+)"/m);
  if (!tagMatch || tagMatch[1] !== manifest.pdfium.tag) {
    errors.push({
      code: "BUILD_SCRIPT_PDFIUM_TAG_MISMATCH",
      message: `PDFIUM_TAG (${tagMatch ? tagMatch[1] : "missing"}) != ${manifest.pdfium.tag}.`,
    });
  }
  if (!shaMatch || shaMatch[1] !== manifest.pdfium.sha256) {
    errors.push({
      code: "BUILD_SCRIPT_PDFIUM_SHA_MISMATCH",
      message: "PDFIUM_SHA256 in native/build-wasm.sh does not match wasm-toolchain.json.",
    });
  }
}

function checkDependabot(text, errors) {
  const hasDockerEcosystem = /package-ecosystem:\s*["']?docker["']?/.test(text);
  const hasDockerDir = /directory:\s*["']?\/docker["']?/.test(text);
  if (!hasDockerEcosystem || !hasDockerDir) {
    errors.push({
      code: "DEPENDABOT_NO_DOCKER",
      message: ".github/dependabot.yml must monitor the docker ecosystem under /docker.",
    });
  }
}

function extractActionPins(text, actionPattern, inputKey) {
  const regex = new RegExp(
    `${actionPattern}@[^\\n]+\\n(?:\\s+with:\\n)?(?:\\s+${inputKey}:\\s*["']?([^\\n"']+)["']?)?`,
    "g",
  );
  const pins = [];
  for (const match of text.matchAll(regex)) {
    if (match[1]) pins.push(match[1].trim());
  }
  return pins;
}

function isDynamicStepOutput(value) {
  return /^\$\{\{\s*steps\.[^}]+\s*\}\}$/.test(value);
}

function validatePins(filePath, pins, expected, code, label, errors) {
  for (const pin of pins) {
    if (!isDynamicStepOutput(pin) && pin !== expected) {
      errors.push({ code, message: `${filePath} pins ${label} ${pin}, expected ${expected}.` });
    }
  }
}

function checkWorkflow(filePath, text, manifest, requireCiPin, errors, warnings) {
  if (!text.includes("native/build-wasm.sh")) return;
  const rustPins = extractActionPins(text, "dtolnay\\/rust-toolchain", "toolchain");
  const emsdkPins = extractActionPins(text, "emscripten-core\\/setup-emsdk", "version");
  const readsManifest = text.includes("native/wasm-toolchain.json");

  validatePins(filePath, rustPins, manifest.rustVersion, "CI_RUST_MISMATCH", "Rust", errors);
  validatePins(
    filePath,
    emsdkPins,
    manifest.emscriptenVersion,
    "CI_EMSDK_MISMATCH",
    "Emscripten",
    errors,
  );
  const hasRustPin = rustPins.some(
    (p) => (readsManifest && isDynamicStepOutput(p)) || p === manifest.rustVersion,
  );
  const hasEmsdkPin = emsdkPins.some(
    (p) => (readsManifest && isDynamicStepOutput(p)) || p === manifest.emscriptenVersion,
  );
  if (!hasRustPin || !hasEmsdkPin) {
    const entry = {
      code: "CI_TOOLCHAIN_UNPINNED",
      message: `${filePath} runs native/build-wasm.sh without reading native/wasm-toolchain.json or pinning matching versions.`,
    };
    if (requireCiPin) errors.push(entry);
    else warnings.push(entry);
  }
}

function runFileCheck(filePath, missingCode, checker, errors) {
  if (!existsSync(filePath)) {
    errors.push({ code: missingCode, message: `Missing ${filePath}` });
    return;
  }
  checker(readFileSync(filePath, "utf8"));
}

export function checkWasmToolchain(options = {}) {
  const root = options.root ?? process.cwd();
  const toolchainPath = options.toolchain ?? resolve(root, "native/wasm-toolchain.json");
  const dockerfilePath = options.dockerfile ?? resolve(root, "docker/Dockerfile.wasm");
  const dockerScriptPath = options.dockerScript ?? resolve(root, "docker/build-wasm-docker.sh");
  const buildScriptPath = options.buildScript ?? resolve(root, "native/build-wasm.sh");
  const dependabotPath = options.dependabot ?? resolve(root, ".github/dependabot.yml");
  const defaultWorkflows = [
    resolve(root, ".github/workflows/ci.yml"),
    resolve(root, ".github/workflows/security-audit.yml"),
  ].filter((p) => existsSync(p));
  const workflows = options.workflows?.length ? options.workflows : defaultWorkflows;

  const errors = [];
  const warnings = [];
  if (!existsSync(toolchainPath)) {
    return {
      ok: false,
      errors: [{ code: "TOOLCHAIN_NOT_FOUND", message: `Missing ${toolchainPath}` }],
      warnings,
    };
  }
  const manifest = JSON.parse(readFileSync(toolchainPath, "utf8"));
  if (!validateToolchainManifest(manifest, errors)) {
    return { ok: false, errors, warnings };
  }
  runFileCheck(
    dockerfilePath,
    "DOCKERFILE_NOT_FOUND",
    (text) => checkDockerfile(text, manifest, errors),
    errors,
  );
  runFileCheck(
    dockerScriptPath,
    "DOCKER_SCRIPT_NOT_FOUND",
    (text) => checkDockerScript(text, errors),
    errors,
  );
  runFileCheck(
    buildScriptPath,
    "BUILD_SCRIPT_NOT_FOUND",
    (text) => checkBuildScript(text, manifest, errors),
    errors,
  );
  if (existsSync(dependabotPath)) {
    checkDependabot(readFileSync(dependabotPath, "utf8"), errors);
  } else {
    warnings.push({ code: "DEPENDABOT_NOT_FOUND", message: `Missing ${dependabotPath}` });
  }
  for (const wf of workflows) {
    if (existsSync(wf)) {
      checkWorkflow(
        wf,
        readFileSync(wf, "utf8"),
        manifest,
        Boolean(options.requireCiPin),
        errors,
        warnings,
      );
    }
  }
  return {
    ok: errors.length === 0,
    pinned: {
      rustVersion: manifest.rustVersion,
      emscriptenVersion: manifest.emscriptenVersion,
      rustTarget: manifest.rustTarget,
      pdfiumTag: manifest.pdfium.tag,
    },
    errors,
    warnings,
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const result = checkWasmToolchain(opts);
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.ok) {
    console.log(
      `[wasm-toolchain] PASS (Rust ${result.pinned.rustVersion}, Emscripten ${result.pinned.emscriptenVersion}, PDFium ${result.pinned.pdfiumTag})`,
    );
    for (const w of result.warnings) {
      console.warn(`[wasm-toolchain] WARN [${w.code}]: ${w.message}`);
    }
  } else {
    for (const e of result.errors) {
      console.error(`[wasm-toolchain] FAIL [${e.code}]: ${e.message}`);
    }
  }
  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}

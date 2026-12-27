// biome-ignore-start lint/style/useNamingConvention: External WASM ABI, Cargo metadata, and env keys
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { checkMsrvCompat } from "../../../scripts/check-msrv-compat.mjs";
import { checkWasmToolchain } from "../../../scripts/check-wasm-toolchain.mjs";
import {
  probeCoreModule,
  probePdfiumModule,
  WASM_ABI_SPEC,
} from "../../../scripts/check-worker-wasm-abi.mjs";

const execFileAsync = promisify(execFile);
const REPO_ROOT = resolve(process.cwd());
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeMockPdfium(omit: string[] = []): Record<string, unknown> {
  const omitSet = new Set(omit);
  const mod: Record<string, unknown> = {
    HEAPU8: new Uint8Array(64),
    addFunction: () => 1,
    removeFunction: () => undefined,
  };
  for (const sym of WASM_ABI_SPEC.pdfium.required) {
    if (omitSet.has(sym)) continue;
    if (sym === "_FPDF_GetLastError") mod[sym] = () => 0;
    else if (sym === "_malloc") mod[sym] = () => 16;
    else mod[sym] = () => 0;
  }
  for (const opt of WASM_ABI_SPEC.pdfium.optional) {
    if (omitSet.has(opt.name)) continue;
    mod[opt.name] = () => 0;
  }
  return mod;
}

function makeMockCore(omit: string[] = [], version = "0.2.0"): Record<string, unknown> {
  const omitSet = new Set(omit);
  const mod: Record<string, unknown> = {
    HEAPU8: new Uint8Array(64),
    UTF8ToString: (ptr: number) => (ptr === 42 ? version : ""),
  };
  for (const sym of WASM_ABI_SPEC.core.required) {
    if (omitSet.has(sym)) continue;
    if (sym === "_vellum_rs_version") mod[sym] = () => 42;
    else if (sym === "_vellum_rs_store_create") mod[sym] = () => 10;
    else if (sym === "_vellum_rs_index_create") mod[sym] = () => 20;
    else if (sym === "_vellum_rs_store_can_undo") mod[sym] = () => 0;
    else mod[sym] = () => 0;
  }
  for (const opt of WASM_ABI_SPEC.core.optional) {
    if (omitSet.has(opt.name)) continue;
    mod[opt.name] = () => 0;
  }
  return mod;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("Phase 109-3: WASM toolchain single source of truth (#1273)", () => {
  it("passes on the real repository configuration", () => {
    const result = checkWasmToolchain({ root: REPO_ROOT, requireCiPin: true });
    expect(result.ok).toBe(true);
    expect(result.errors).toHaveLength(0);
    expect(result.warnings).toHaveLength(0);
    expect(result.pinned?.rustVersion).toBe("1.100.1");
    expect(result.pinned?.emscriptenVersion).toBe("7.0.5");
  });

  it("detects unpinned FROM, mismatched Rust/Emscripten, missing --locked, and CI mismatch", () => {
    const dir = makeTempDir("vellum-tc-");
    const manifestPath = join(dir, "wasm-toolchain.json");
    writeFileSync(
      manifestPath,
      JSON.stringify({
        schemaVersion: 1,
        rustVersion: "1.100.1",
        rustTarget: "wasm32-unknown-emscripten",
        emscriptenVersion: "7.0.5",
        emsdkBaseImage: `emscripten/emsdk:7.0.5@sha256:${"a".repeat(64)}`,
        pdfium: {
          tag: "chromium/8230",
          version: "162.0.8230.0",
          sha256: "b".repeat(64),
        },
      }),
    );
    const dockerfile = join(dir, "Dockerfile.wasm");
    writeFileSync(
      dockerfile,
      "FROM emscripten/emsdk:4.0.6\nARG EMSDK_VERSION=4.0.6\nARG RUST_VERSION=1.86.0\n",
    );
    const dockerScript = join(dir, "build-wasm-docker.sh");
    writeFileSync(dockerScript, 'IMAGE="vellum-wasm-builder:latest"\n');
    const buildScript = join(dir, "build-wasm.sh");
    writeFileSync(
      buildScript,
      'PDFIUM_TAG="chromium/9999"\nPDFIUM_SHA256="0"\ncargo build --release -p vellum-wasm\n',
    );
    const dependabot = join(dir, "dependabot.yml");
    writeFileSync(dependabot, 'version: 2\nupdates:\n  - package-ecosystem: "npm"\n');
    const workflow = join(dir, "security-audit.yml");
    writeFileSync(
      workflow,
      [
        "steps:",
        "  - uses: dtolnay/rust-toolchain@deadbeef",
        "    with:",
        "      toolchain: 1.86.0",
        "  - uses: emscripten-core/setup-emsdk@deadbeef",
        "    with:",
        "      version: 4.0.6",
        "  - run: bash native/build-wasm.sh",
      ].join("\n"),
    );

    const res = checkWasmToolchain({
      root: dir,
      toolchain: manifestPath,
      dockerfile,
      dockerScript,
      buildScript,
      dependabot,
      workflows: [workflow],
      requireCiPin: true,
    });
    const codes = new Set(res.errors.map((e: { code: string }) => e.code));
    expect(res.ok).toBe(false);
    expect(codes.has("DOCKERFILE_UNPINNED_FROM")).toBe(true);
    expect(codes.has("DOCKERFILE_RUST_MISMATCH")).toBe(true);
    expect(codes.has("DOCKERFILE_EMSDK_MISMATCH")).toBe(true);
    expect(codes.has("DOCKER_SCRIPT_MUTATES_LATEST")).toBe(true);
    expect(codes.has("BUILD_SCRIPT_NOT_LOCKED")).toBe(true);
    expect(codes.has("DEPENDABOT_NO_DOCKER")).toBe(true);
    expect(codes.has("CI_RUST_MISMATCH")).toBe(true);
    expect(codes.has("CI_EMSDK_MISMATCH")).toBe(true);
  });
});

describe("Phase 109-3: Worker dual-WASM ABI contract (#1293)", () => {
  it("passes complete mock pdfium and core modules with smoke lifecycle", () => {
    const pdfium = probePdfiumModule(makeMockPdfium());
    const core = probeCoreModule(makeMockCore());
    expect(pdfium.status).toBe("pass");
    expect(pdfium.smokeOk).toBe(true);
    expect(core.status).toBe("pass");
    expect(core.smokeOk).toBe(true);
  });

  it("marks missing optional exports as degraded with fallback policy", () => {
    const pdfium = probePdfiumModule(makeMockPdfium(["_FPDF_AddInstalledFont"]));
    const core = probeCoreModule(makeMockCore(["_vellum_rs_encrypt_aes_cbc"]));
    expect(pdfium.status).toBe("degraded");
    expect(pdfium.missingOptional[0]?.fallback.length).toBeGreaterThan(0);
    expect(pdfium.smokeOk).toBe(true);
    expect(core.status).toBe("degraded");
    expect(core.missingOptional[0]?.fallback.length).toBeGreaterThan(0);
    expect(core.smokeOk).toBe(true);
  });

  it("fails on missing required exports or failed smoke calls", () => {
    const missingPdfium = probePdfiumModule(makeMockPdfium(["_FPDF_LoadMemDocument"]));
    expect(missingPdfium.status).toBe("fail");
    expect(missingPdfium.missingRequired).toContain("_FPDF_LoadMemDocument");
    expect(missingPdfium.smokeOk).toBe(false);

    const badCore = probeCoreModule(makeMockCore([], ""));
    expect(badCore.status).toBe("fail");
    expect(badCore.smokeOk).toBe(false);
  });

  it("reports privacy-safe skipped status when built artifacts are absent", () => {
    const emptyDir = makeTempDir("vellum-no-wasm-");
    const raw = execFileSync(
      "node",
      ["scripts/check-worker-wasm-abi.mjs", "--wasm-dir", emptyDir, "--json"],
      { cwd: REPO_ROOT, encoding: "utf8" },
    );
    const parsed = JSON.parse(raw);
    expect(parsed.status).toBe("skipped");
    expect(raw).not.toContain(emptyDir);
    expect(parsed.modules.map((m: { module: string }) => m.module)).toEqual([
      "pdfium.wasm",
      "vellum_core.wasm",
    ]);
  });
});

describe("Phase 109-3: MSRV compatibility checker (#1376)", () => {
  it("passes on the real repository Cargo.lock with pinned Rust 1.100.1", () => {
    const result = checkMsrvCompat({ root: REPO_ROOT });
    expect(result.ok).toBe(true);
    expect(result.pinnedRust).toBe("1.100.1");
    expect(result.maxRequiredRust).toBe("1.89.0");
  });

  it("fails with DEP_MSRV_INCOMPATIBLE when pinned Rust is older than locked crate MSRV", () => {
    const dir = makeTempDir("vellum-msrv-");
    const cargoToml = join(dir, "Cargo.toml");
    const metadataFile = join(dir, "metadata.json");
    writeFileSync(cargoToml, '[workspace.package]\nedition = "2024"\n');
    writeFileSync(
      metadataFile,
      JSON.stringify({
        packages: [
          { name: "uuid", version: "1.30.0", rust_version: "1.89.0" },
          { name: "zeroize", version: "1.9.2", rust_version: "1.85" },
        ],
      }),
    );
    const incompatible = checkMsrvCompat({
      root: dir,
      cargoToml,
      metadataPath: metadataFile,
      rustVersion: "1.86.0",
    });
    expect(incompatible.ok).toBe(false);
    expect(incompatible.errors[0]?.code).toBe("DEP_MSRV_INCOMPATIBLE");
    expect(incompatible.errors[0]?.message).toContain("uuid@1.30.0");

    const compatible = checkMsrvCompat({
      root: dir,
      cargoToml,
      metadataPath: metadataFile,
      rustVersion: "1.89.0",
    });
    expect(compatible.ok).toBe(true);
  });

  it("distinguishes edition incompatibility and workspace rust-version incompatibility", () => {
    const dir = makeTempDir("vellum-msrv-ed-");
    const cargoToml = join(dir, "Cargo.toml");
    const metadataFile = join(dir, "metadata.json");
    writeFileSync(cargoToml, '[workspace.package]\nedition = "2024"\nrust-version = "1.88.0"\n');
    writeFileSync(metadataFile, JSON.stringify({ packages: [] }));
    const res = checkMsrvCompat({
      root: dir,
      cargoToml,
      metadataPath: metadataFile,
      rustVersion: "1.84.0",
    });
    const codes = res.errors.map((e: { code: string }) => e.code);
    expect(res.ok).toBe(false);
    expect(codes).toContain("EDITION_INCOMPATIBLE");
    expect(codes).toContain("WORKSPACE_MSRV_INCOMPATIBLE");
  });
});

describe("Phase 109-3: Run-isolated Docker WASM builds (#1380)", () => {
  function setupMockDocker(dir: string): { mockBin: string; logFile: string } {
    const mockBin = join(dir, "mock-docker");
    const logFile = join(dir, "docker.log");
    const script = `#!/usr/bin/env bash
set -euo pipefail
LOG="${logFile}"
echo "$*" >> "$LOG"
cmd="$1"
shift
case "$cmd" in
  build)
    iidfile=""
    tag=""
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --iidfile) iidfile="$2"; shift 2 ;;
        -t) tag="$2"; shift 2 ;;
        *) shift ;;
      esac
    done
    if [ -n "$iidfile" ]; then
      printf 'sha256:%s\n' "$(printf '%s' "$tag" | tr -c 'a-f0-9' '0' | cut -c1-64)" > "$iidfile"
    fi
    ;;
  create)
    name=""
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --name) name="$2"; shift 2 ;;
        *) shift ;;
      esac
    done
    echo "cid-\${name}"
    ;;
  start)
    if [ "\${MOCK_DOCKER_FAIL_START:-0}" = "1" ]; then
      echo "simulated compile failure" >&2
      exit 42
    fi
    sleep 0.08
    ;;
  cp)
    src="$1"
    dst="$2"
    if [[ "$src" == *:/workspace/.run-out/* ]]; then
      mkdir -p "$dst"
      run_tag="$(printf '%s' "$src" | sed 's|.*/.run-out/||; s|/\\.$||')"
      printf 'wasm-from-%s' "$run_tag" > "$dst/vellum_core.wasm"
      printf 'pdfium-from-%s' "$run_tag" > "$dst/pdfium.wasm"
    fi
    ;;
  rm|rmi)
    ;;
esac
`;
    writeFileSync(mockBin, script, "utf8");
    chmodSync(mockBin, 0o755);
    return { mockBin, logFile };
  }

  it("runs two concurrent builds without mutating :latest or mixing outputs, and cleans up failed runs", async () => {
    const dir = makeTempDir("vellum-docker-iso-");
    const { mockBin, logFile } = setupMockDocker(dir);
    const outA = join(dir, "out-a");
    const outB = join(dir, "out-b");
    const outFail = join(dir, "out-fail");
    const dockerScript = resolve(REPO_ROOT, "docker/build-wasm-docker.sh");

    const [resA, resB] = await Promise.all([
      execFileAsync("bash", [dockerScript, "--out-dir", outA], {
        env: { ...process.env, VELLUM_DOCKER_BIN: mockBin, VELLUM_DOCKER_RUN_ID: "branch-a" },
      }),
      execFileAsync("bash", [dockerScript, "--out-dir", outB], {
        env: { ...process.env, VELLUM_DOCKER_BIN: mockBin, VELLUM_DOCKER_RUN_ID: "branch-b" },
      }),
    ]);

    expect(resA.stdout).toContain("branch-a");
    expect(resB.stdout).toContain("branch-b");
    expect(readFileSync(join(outA, "vellum_core.wasm"), "utf8")).toBe("wasm-from-branch-a");
    expect(readFileSync(join(outB, "vellum_core.wasm"), "utf8")).toBe("wasm-from-branch-b");

    // Simulate mid-run failure and confirm cleanup without creating output files.
    let failCode = 0;
    try {
      await execFileAsync("bash", [dockerScript, "--out-dir", outFail], {
        env: {
          ...process.env,
          VELLUM_DOCKER_BIN: mockBin,
          VELLUM_DOCKER_RUN_ID: "branch-fail",
          MOCK_DOCKER_FAIL_START: "1",
        },
      });
    } catch (err) {
      failCode = (err as { code?: number }).code ?? 1;
    }
    expect(failCode).not.toBe(0);
    expect(existsSync(join(outFail, "vellum_core.wasm"))).toBe(false);

    const log = readFileSync(logFile, "utf8");
    expect(log).not.toContain("vellum-wasm-builder:latest");
    expect(log).toContain("rm -f cid-vellum-wasm-build-branch-a");
    expect(log).toContain("rm -f cid-vellum-wasm-build-branch-b");
    expect(log).toContain("rm -f cid-vellum-wasm-build-branch-fail");
    expect(log).toContain("rmi vellum-wasm-builder:run-branch-a");
    expect(log).toContain("rmi vellum-wasm-builder:run-branch-b");
    expect(log).toContain("rmi vellum-wasm-builder:run-branch-fail");
  });
});
// biome-ignore-end lint/style/useNamingConvention: External WASM ABI, Cargo metadata, and env keys

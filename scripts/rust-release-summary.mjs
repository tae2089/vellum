import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";

export const REQUIRED_RUST_CRATES = Object.freeze(["vellum-core", "vellum-wasm"]);
export const RUST_PROFILES = Object.freeze(["dev", "release"]);

const RUNNING_RE = /^\s*Running\s+(.+?)\s+\(([^)]+)\)\s*$/;
const DOCTEST_RE = /^\s*Doc-tests\s+([A-Za-z0-9_-]+)\s*$/;
const RESULT_RE =
  /^test result:\s+(ok|FAILED)\.\s+(\d+)\s+passed;\s+(\d+)\s+failed;\s+(\d+)\s+ignored;\s+(\d+)\s+measured;\s+(\d+)\s+filtered out/;

function normalizePath(value) {
  return String(value ?? "")
    .replaceAll("\\", "/")
    .trim();
}

function emptyBucket() {
  return { targets: 0, passed: 0, failed: 0, ignored: 0, filtered: 0 };
}

function emptyCrateCounts() {
  return {
    unit: emptyBucket(),
    integration: emptyBucket(),
    doc: emptyBucket(),
  };
}

function mapKindFromCargoTarget(kinds) {
  if (!Array.isArray(kinds)) return "other";
  if (kinds.includes("test")) return "integration";
  if (kinds.includes("lib") || kinds.includes("rlib") || kinds.includes("staticlib")) return "unit";
  if (kinds.includes("bin")) return "unit";
  return "other";
}

function extractCrateNameFromPackageId(packageId) {
  const raw = String(packageId ?? "");
  const hashMatch = /#([A-Za-z0-9_-]+)@/.exec(raw);
  if (hashMatch) return hashMatch[1];
  const spaceMatch = /^([A-Za-z0-9_-]+)\s+/.exec(raw);
  if (spaceMatch) return spaceMatch[1];
  return null;
}

/**
 * Builds an executable-path lookup map from `cargo test --no-run --message-format=json` output.
 * Used internally to attribute unit/integration binaries accurately without exposing paths.
 */
export function buildExecutableMap(metadataJsonl) {
  const map = new Map();
  if (typeof metadataJsonl !== "string" || !metadataJsonl.trim()) return map;
  for (const line of metadataJsonl.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (msg?.reason !== "compiler-artifact" || !msg.executable) continue;
    const crateName = extractCrateNameFromPackageId(msg.package_id);
    if (!crateName) continue;
    const entry = {
      crateName,
      kind: mapKindFromCargoTarget(msg.target?.kind),
    };
    const exe = normalizePath(msg.executable);
    map.set(exe, entry);
    map.set(basename(exe), entry);
  }
  return map;
}

function inferCrateFromHeader(header, knownCrates, metadataMap) {
  if (header.kind === "doc") {
    const normalized = header.rawLabel.replaceAll("_", "-");
    return knownCrates.includes(normalized) ? normalized : null;
  }
  if (metadataMap && header.executable) {
    const normExe = normalizePath(header.executable);
    const direct = metadataMap.get(normExe);
    if (direct) return direct.crateName;
    const byBase = metadataMap.get(basename(normExe));
    if (byBase) return byBase.crateName;
  }
  const exe = normalizePath(header.executable);
  for (const crate of knownCrates) {
    const snake = crate.replaceAll("-", "_");
    if (exe.includes(`/build/${crate}/`) || exe.includes(`/${crate}/`)) {
      return crate;
    }
    if (
      header.kind === "unit" &&
      (basename(exe).startsWith(`${snake}-`) || basename(exe) === snake)
    ) {
      return crate;
    }
  }
  return null;
}

function parseHeaderLine(line) {
  const runMatch = RUNNING_RE.exec(line);
  if (runMatch) {
    const rawLabel = runMatch[1].trim();
    const executable = runMatch[2].trim();
    let kind = "other";
    if (rawLabel.startsWith("unittests ")) kind = "unit";
    else if (rawLabel.startsWith("tests/")) kind = "integration";
    return { kind, rawLabel, executable };
  }
  const docMatch = DOCTEST_RE.exec(line);
  if (docMatch) {
    return { kind: "doc", rawLabel: docMatch[1].trim(), executable: "" };
  }
  return null;
}

function parseResultLine(line) {
  const match = RESULT_RE.exec(line.trim());
  if (!match) return null;
  return {
    ok: match[1] === "ok",
    passed: Number.parseInt(match[2], 10),
    failed: Number.parseInt(match[3], 10),
    ignored: Number.parseInt(match[4], 10),
    filtered: Number.parseInt(match[6], 10),
  };
}

function extractHeaders(text) {
  const headers = [];
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const parsed = parseHeaderLine(line);
    if (parsed) headers.push(parsed);
  }
  return headers;
}

function extractResults(text) {
  const results = [];
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const parsed = parseResultLine(line);
    if (parsed) results.push(parsed);
  }
  return results;
}

/**
 * Parses separated Cargo stderr (target headers) and stdout (`test result:` lines)
 * in strict 1:1 order so aborted/crashed binaries are caught immediately.
 */
export function parseCargoTestStreams({
  stdout = "",
  stderr = "",
  metadataMap = new Map(),
  knownCrates = REQUIRED_RUST_CRATES,
}) {
  const headers = extractHeaders(stderr);
  const results = extractResults(stdout);
  return { headers, results, metadataMap, knownCrates };
}

/**
 * Parses a single combined Cargo output log (`2>&1`) for convenience and mock tests.
 */
export function parseCargoCombinedLog(
  combinedLog = "",
  metadataMap = new Map(),
  knownCrates = REQUIRED_RUST_CRATES,
) {
  const headers = extractHeaders(combinedLog);
  const results = extractResults(combinedLog);
  return { headers, results, metadataMap, knownCrates };
}

function accumulateTargetResult(cratesMap, header, result, knownCrates, metadataMap) {
  const crateName = inferCrateFromHeader(header, knownCrates, metadataMap);
  if (!crateName) return { attributed: false, failedTarget: !result.ok || result.failed > 0 };
  if (!cratesMap.has(crateName)) cratesMap.set(crateName, emptyCrateCounts());
  const crateCounts = cratesMap.get(crateName);
  const bucketKey =
    header.kind === "unit" || header.kind === "integration" || header.kind === "doc"
      ? header.kind
      : "unit";
  const bucket = crateCounts[bucketKey];
  bucket.targets += 1;
  bucket.passed += result.passed;
  bucket.failed += result.failed;
  bucket.ignored += result.ignored;
  bucket.filtered += result.filtered;
  return { attributed: true, failedTarget: !result.ok || result.failed > 0 };
}

function evaluateCrateReasons(crate, cratesMap, requireUnitAndIntegration) {
  const counts = cratesMap.get(crate);
  if (!counts) return [`missing_crate:${crate}`];
  if (!requireUnitAndIntegration) return [];
  const reasons = [];
  if (counts.unit.targets === 0 || counts.unit.passed === 0) {
    reasons.push(`missing_unit_tests:${crate}`);
  }
  if (counts.integration.targets === 0 || counts.integration.passed === 0) {
    reasons.push(`missing_integration_tests:${crate}`);
  }
  return reasons;
}

function evaluateFailureReasons({
  profile,
  exitCode,
  headers,
  results,
  unattributedTargets,
  failedTargets,
  cratesMap,
  requiredCrates,
  requireUnitAndIntegration,
}) {
  const reasons = [];
  if (!RUST_PROFILES.includes(profile)) reasons.push("invalid_profile");
  if (exitCode !== 0) reasons.push("nonzero_exit");
  if (headers.length === 0) reasons.push("no_targets_executed");
  if (headers.length !== results.length) reasons.push("aborted_or_missing_result");
  if (unattributedTargets > 0) reasons.push("unattributed_target");
  if (failedTargets > 0) reasons.push("test_failed");

  for (const crate of requiredCrates) {
    reasons.push(...evaluateCrateReasons(crate, cratesMap, requireUnitAndIntegration));
  }
  return reasons;
}

/**
 * Produces a privacy-safe summary for a Rust workspace test run (`dev` or `release`) (#1297).
 * Prints strictly profile, crate names, test counts, and status codes.
 */
export function summarizeRustTestRun({
  profile = "release",
  exitCode = 1,
  stdout = "",
  stderr = "",
  combinedLog = "",
  metadataJsonl = "",
  requiredCrates = REQUIRED_RUST_CRATES,
  requireUnitAndIntegration = true,
}) {
  const normalizedProfile = String(profile).trim().toLowerCase();
  const metadataMap = buildExecutableMap(metadataJsonl);
  const parsed = combinedLog
    ? parseCargoCombinedLog(combinedLog, metadataMap, requiredCrates)
    : parseCargoTestStreams({ stdout, stderr, metadataMap, knownCrates: requiredCrates });

  const cratesMap = new Map();
  let unattributedTargets = 0;
  let failedTargets = 0;
  const pairCount = Math.min(parsed.headers.length, parsed.results.length);
  for (let i = 0; i < pairCount; i++) {
    const outcome = accumulateTargetResult(
      cratesMap,
      parsed.headers[i],
      parsed.results[i],
      requiredCrates,
      metadataMap,
    );
    if (!outcome.attributed) unattributedTargets += 1;
    if (outcome.failedTarget) failedTargets += 1;
  }

  const reasons = evaluateFailureReasons({
    profile: normalizedProfile,
    exitCode,
    headers: parsed.headers,
    results: parsed.results,
    unattributedTargets,
    failedTargets,
    cratesMap,
    requiredCrates,
    requireUnitAndIntegration,
  });

  const crates = requiredCrates.map((name) => ({
    name,
    counts: cratesMap.get(name) ?? emptyCrateCounts(),
    present: cratesMap.has(name),
  }));
  return {
    profile: normalizedProfile,
    status: reasons.length === 0 ? "passed" : "failed",
    reasons,
    targetsExecuted: parsed.headers.length,
    resultsParsed: parsed.results.length,
    crates,
  };
}

function fmtBucket(bucket) {
  return `${bucket.passed} pass / ${bucket.failed} fail / ${bucket.ignored} ign`;
}

/**
 * Formats one or more Rust test run summaries (e.g. dev vs release) without leaking raw logs.
 */
export function formatRustSummaryMarkdown(runs, heading = "Rust Workspace Test Summary") {
  const list = Array.isArray(runs) ? runs : [runs];
  const lines = [
    `### ${heading}`,
    "",
    "| Profile | Crate | Unit | Integration | Doc | Status |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const run of list) {
    for (const crate of run.crates) {
      const crateOk =
        crate.present &&
        crate.counts.unit.failed === 0 &&
        crate.counts.integration.failed === 0 &&
        crate.counts.doc.failed === 0 &&
        crate.counts.unit.passed > 0 &&
        crate.counts.integration.passed > 0;
      const rowStatus = run.status === "passed" && crateOk ? "passed" : "failed";
      lines.push(
        `| ${run.profile} | ${crate.name} | ${fmtBucket(crate.counts.unit)} | ${fmtBucket(crate.counts.integration)} | ${fmtBucket(crate.counts.doc)} | ${rowStatus} |`,
      );
    }
    lines.push(
      `| ${run.profile} | *(overall)* | targets=${run.targetsExecuted} | results=${run.resultsParsed} | reasons=${run.reasons.length > 0 ? run.reasons.join(",") : "none"} | **${run.status.toUpperCase()}** |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function readOptionalFile(filePath) {
  return filePath && existsSync(filePath) ? readFileSync(filePath, "utf8") : "";
}

function applyCliFlag(state, flag, value) {
  if (flag === "--profile") state.profile = value;
  else if (flag === "--exit-code") state.exitCode = Number.parseInt(value, 10);
  else if (flag === "--stdout") state.stdoutFile = value;
  else if (flag === "--stderr") state.stderrFile = value;
  else if (flag === "--log") state.logFile = value;
  else if (flag === "--metadata") state.metadataFile = value;
}

function parseCliArgs(argv) {
  const state = {
    profile: "release",
    exitCode: 1,
    stdoutFile: "",
    stderrFile: "",
    logFile: "",
    metadataFile: "",
    stepSummary: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--step-summary") state.stepSummary = true;
    else if (argv[i + 1] !== undefined) applyCliFlag(state, arg, argv[++i]);
  }
  return state;
}

function runCli(argv) {
  const args = parseCliArgs(argv);
  const summary = summarizeRustTestRun({
    profile: args.profile,
    exitCode: Number.isFinite(args.exitCode) ? args.exitCode : 1,
    stdout: readOptionalFile(args.stdoutFile),
    stderr: readOptionalFile(args.stderrFile),
    combinedLog: readOptionalFile(args.logFile),
    metadataJsonl: readOptionalFile(args.metadataFile),
  });
  const markdown = formatRustSummaryMarkdown(
    summary,
    args.profile === "release"
      ? "Rust Workspace Test Summary (release)"
      : "Rust Workspace Test Summary (dev)",
  );
  process.stdout.write(markdown);
  if (args.stepSummary && process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
  }
  process.exit(summary.status === "passed" ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(process.argv.slice(2));
}

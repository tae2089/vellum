import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

const FULL_SHA_RE = /^[0-9a-f]{40}$/;
const EXTERNAL_ACTION_RE = /^([^@\s/]+\/[^@\s]+)(?:@(.*))?$/;
const BLOCK_SCALAR_END_RE = /:\s*[|>][+-]?\d*\s*$/;
const KEY_VALUE_RE = /^([A-Za-z0-9_-]+)\s*:(.*)$/;

function stepQuotedChar(rawLine, idx, quote) {
  const ch = rawLine[idx];
  if (quote === '"' && ch === "\\") return { nextIdx: idx + 1, quote };
  if (quote === "'" && ch === "'" && rawLine[idx + 1] === "'") return { nextIdx: idx + 1, quote };
  return { nextIdx: idx, quote: ch === quote ? null : quote };
}

function stripYamlComment(rawLine) {
  let quote = null;
  for (let i = 0; i < rawLine.length; i++) {
    if (quote) {
      const next = stepQuotedChar(rawLine, i, quote);
      i = next.nextIdx;
      quote = next.quote;
      continue;
    }
    const ch = rawLine[i];
    if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === "#" && (i === 0 || /\s/.test(rawLine[i - 1]))) {
      return { text: rawLine.slice(0, i), unbalancedQuote: false };
    }
  }
  return { text: rawLine, unbalancedQuote: quote !== null };
}

function unquoteScalar(value) {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed[0] === '"' && trimmed.at(-1) === '"') {
    return { value: trimmed.slice(1, -1), quoted: true };
  }
  if (trimmed.length >= 2 && trimmed[0] === "'" && trimmed.at(-1) === "'") {
    return { value: trimmed.slice(1, -1).replaceAll("''", "'"), quoted: true };
  }
  return { value: trimmed, quoted: false };
}

function parseLines(content) {
  const lines = [];
  let hasSyntaxIssue = false;
  let blockIndent = null;

  for (const rawLine of content.split(/\r?\n/)) {
    if (/^\s*$/.test(rawLine)) continue;
    const indent = rawLine.length - rawLine.trimStart().length;

    if (blockIndent !== null) {
      if (indent > blockIndent) continue;
      blockIndent = null;
    }
    if (/^\t|^ +\t/.test(rawLine)) {
      hasSyntaxIssue = true;
      continue;
    }

    const stripped = stripYamlComment(rawLine);
    if (stripped.unbalancedQuote) {
      hasSyntaxIssue = true;
      continue;
    }
    const trimmed = stripped.text.trim();
    if (!trimmed) continue;

    lines.push({ indent, text: trimmed });
    if (BLOCK_SCALAR_END_RE.test(trimmed)) {
      blockIndent = indent;
    }
  }
  return { lines, hasSyntaxIssue };
}

function isUnavailableScalar(raw) {
  const v = raw.trim();
  if (!v || /^[|>][+-]?\d*$/.test(v)) return true;
  if (v.startsWith("*") || v.startsWith("&") || v.includes("${{")) return true;
  return v.startsWith("{") || v.startsWith("[");
}

function addFinding(findings, path, rule, status, stats) {
  if (status === "unavailable" && stats) stats.unavailableConstructs += 1;
  findings.push({ path, rule, status });
}

function evaluateUsesValue(rawValue, relPath, findings, stats) {
  if (isUnavailableScalar(rawValue)) {
    addFinding(findings, relPath, "workflow-construct-unavailable", "unavailable", stats);
    return { kind: "unavailable", slug: null };
  }
  const { value } = unquoteScalar(rawValue);
  if (value.startsWith("./")) {
    stats.localActions += 1;
    return { kind: "local", slug: value.toLowerCase() };
  }
  if (/^(?:docker|https?):\/\//.test(value)) {
    addFinding(findings, relPath, "workflow-construct-unavailable", "unavailable", stats);
    return { kind: "unavailable", slug: null };
  }

  stats.externalActions += 1;
  const match = EXTERNAL_ACTION_RE.exec(value);
  if (!match || !FULL_SHA_RE.test(match[2] ?? "")) {
    addFinding(findings, relPath, "external-action-sha-pin", "violation");
  }
  return { kind: "external", slug: match ? match[1].toLowerCase() : null };
}

function evaluatePersistCredentials(withInline, withBodyLines) {
  if (withInline.length > 0) return "unavailable";
  let sawMergeAlias = false;
  let foundValue = null;

  for (const entry of withBodyLines) {
    if (/^(?:<<\s*:|\*)/.test(entry.text)) {
      sawMergeAlias = true;
      continue;
    }
    const kv = KEY_VALUE_RE.exec(entry.text);
    if (kv && kv[1] === "persist-credentials") foundValue = kv[2].trim();
  }
  if (foundValue === null) return sawMergeAlias ? "unavailable" : "violation";
  if (isUnavailableScalar(foundValue)) return "unavailable";
  const { value, quoted } = unquoteScalar(foundValue);
  return !quoted && value === "false" ? "passed" : "violation";
}

function parseStepFields(stepLines, bodyIndent) {
  let usesRaw = null;
  let hasWith = false;
  let withInline = "";
  let hasUnsupported = false;
  const withBodyLines = [];

  for (let i = 0; i < stepLines.length; i++) {
    const line = stepLines[i];
    if (line.indent !== bodyIndent) continue;
    if (/^<<\s*:/.test(line.text)) {
      hasUnsupported = true;
      continue;
    }
    const kv = KEY_VALUE_RE.exec(line.text);
    if (!kv) continue;
    const [, key, rawRest] = kv;
    const rest = rawRest.trim();
    if (key === "uses") {
      usesRaw = rest;
    } else if (key === "with") {
      hasWith = true;
      withInline = rest;
      for (let j = i + 1; j < stepLines.length && stepLines[j].indent > bodyIndent; j++) {
        withBodyLines.push(stepLines[j]);
      }
    }
  }
  return { usesRaw, hasWith, withInline, withBodyLines, hasUnsupported };
}

function inspectStepBlock(rawStepLines, relPath, findings, stats) {
  const dashMatch = /^-(?:\s+(.*))?$/.exec(rawStepLines[0].text);
  const rest = (dashMatch?.[1] ?? "").trim();
  const first = rest
    ? [{ indent: rawStepLines[0].indent + (rawStepLines[0].text.length - rest.length), text: rest }]
    : [];
  const combined = [...first, ...rawStepLines.slice(1)];
  if (combined.length === 0) return;

  if (/^[*{[]/.test(combined[0].text)) {
    addFinding(findings, relPath, "workflow-construct-unavailable", "unavailable", stats);
    return;
  }

  const step = parseStepFields(combined, combined[0].indent);
  if (step.usesRaw === null) {
    if (step.hasUnsupported) {
      addFinding(findings, relPath, "workflow-construct-unavailable", "unavailable", stats);
    }
    return;
  }

  const uses = evaluateUsesValue(step.usesRaw, relPath, findings, stats);
  if (uses.slug !== "actions/checkout" && !uses.slug?.startsWith("actions/checkout/")) return;

  stats.checkoutSteps += 1;
  const outcome = step.hasWith
    ? evaluatePersistCredentials(step.withInline, step.withBodyLines)
    : "violation";
  if (outcome !== "passed") {
    addFinding(findings, relPath, "checkout-persist-credentials", outcome, stats);
  }
}

function inspectStepsSection(lines, startIdx, stepsIndent, relPath, findings, stats) {
  let idx = startIdx;
  while (idx < lines.length && lines[idx].indent > stepsIndent) {
    if (!/^-(?:\s|$)/.test(lines[idx].text)) {
      addFinding(findings, relPath, "workflow-parse", "unavailable", stats);
      return idx + 1;
    }
    const dashIndent = lines[idx].indent;
    const block = [lines[idx++]];
    while (idx < lines.length && lines[idx].indent > dashIndent) block.push(lines[idx++]);
    inspectStepBlock(block, relPath, findings, stats);
  }
  return idx;
}

function scanJobBody(lines, startIdx, jobIndent, relPath, findings, stats) {
  let idx = startIdx;
  while (idx < lines.length && lines[idx].indent > jobIndent) {
    const inner = lines[idx];
    const kv = KEY_VALUE_RE.exec(inner.text);
    if (kv && kv[1] === "uses") {
      evaluateUsesValue(kv[2].trim(), relPath, findings, stats);
      idx += 1;
    } else if (kv && kv[1] === "steps") {
      if (kv[2].trim().length > 0) {
        addFinding(findings, relPath, "workflow-construct-unavailable", "unavailable", stats);
        idx += 1;
      } else {
        idx = inspectStepsSection(lines, idx + 1, inner.indent, relPath, findings, stats);
      }
    } else {
      idx += 1;
    }
  }
  return idx;
}

function scanJobsSection(lines, startIdx, jobsIndent, relPath, findings, stats) {
  let idx = startIdx;
  let sawJobEntry = false;
  while (idx < lines.length && lines[idx].indent > jobsIndent) {
    const line = lines[idx++];
    const kv = KEY_VALUE_RE.exec(line.text);
    if (!kv) continue;
    sawJobEntry = true;
    if (kv[2].trim().length > 0 && isUnavailableScalar(kv[2].trim())) {
      addFinding(findings, relPath, "workflow-construct-unavailable", "unavailable", stats);
    }
    idx = scanJobBody(lines, idx, line.indent, relPath, findings, stats);
  }
  return sawJobEntry;
}

function deriveStatus(findings) {
  if (findings.some((f) => f.status === "violation")) return "violation";
  if (findings.some((f) => f.status === "unavailable")) return "unavailable";
  return "passed";
}

/**
 * Checks a single GitHub Actions workflow YAML string against SHA-pinning and
 * checkout credential persistence rules (#1208).
 * Findings contain strictly `{ path, rule, status }` with no raw YAML or secrets.
 */
export function checkWorkflowContent(relPath, content) {
  const path = String(relPath).replaceAll("\\", "/");
  const findings = [];
  const stats = { localActions: 0, externalActions: 0, checkoutSteps: 0, unavailableConstructs: 0 };
  const failParse = () => {
    addFinding(findings, path, "workflow-parse", "unavailable", stats);
    return { path, status: "unavailable", findings, summary: stats };
  };

  if (typeof content !== "string" || !content.trim()) return failParse();
  const { lines, hasSyntaxIssue } = parseLines(content);
  if (hasSyntaxIssue || lines.length === 0) return failParse();

  const jobsIdx = lines.findIndex((l) => l.indent === 0 && /^jobs\s*:/.test(l.text));
  if (jobsIdx < 0) return failParse();
  const jobsRest = lines[jobsIdx].text.slice(lines[jobsIdx].text.indexOf(":") + 1).trim();
  if (jobsRest.length > 0) return failParse();
  if (!scanJobsSection(lines, jobsIdx + 1, 0, path, findings, stats)) return failParse();

  return { path, status: deriveStatus(findings), findings, summary: stats };
}

/**
 * Checks all `.yml` / `.yaml` files inside a workflows directory.
 * Never passes silently when the directory is missing or contains no workflows.
 */
export function checkWorkflowDirectory(dirPath, rootDir = process.cwd()) {
  const safeDirRel = relative(rootDir, dirPath).replaceAll("\\", "/") || dirPath;
  if (!existsSync(dirPath)) {
    return {
      passed: false,
      filesChecked: 0,
      findings: [{ path: safeDirRel, rule: "workflow-dir-missing", status: "unavailable" }],
      results: [],
    };
  }
  const files = readdirSync(dirPath)
    .filter((f) => !f.startsWith(".") && /\.ya?ml$/i.test(f))
    .sort();
  if (files.length === 0) {
    return {
      passed: false,
      filesChecked: 0,
      findings: [{ path: safeDirRel, rule: "workflow-dir-empty", status: "unavailable" }],
      results: [],
    };
  }
  const results = files.map((file) => {
    const abs = join(dirPath, file);
    return checkWorkflowContent(
      relative(rootDir, abs).replaceAll("\\", "/"),
      readFileSync(abs, "utf8"),
    );
  });
  const findings = results.flatMap((r) => r.findings);
  return { passed: findings.length === 0, filesChecked: results.length, findings, results };
}

/**
 * Formats workflow check findings with strictly status, relative path, and rule name.
 */
export function formatWorkflowFindings(findings) {
  return findings.map((f) => `[${f.status}] ${f.path} (${f.rule})`).join("\n");
}

function runCli(argv) {
  const root = process.cwd();
  const dirFlag = argv.indexOf("--dir");
  const dirArg =
    dirFlag >= 0 && argv[dirFlag + 1] !== undefined
      ? argv[dirFlag + 1]
      : join(root, ".github/workflows");
  const report = checkWorkflowDirectory(dirArg, root);
  const passed = report.results.filter((r) => r.status === "passed").length;
  const violations = report.findings.filter((f) => f.status === "violation").length;
  const unavailable = report.findings.filter((f) => f.status === "unavailable").length;
  if (report.findings.length > 0) {
    process.stderr.write(`${formatWorkflowFindings(report.findings)}\n`);
  }
  process.stdout.write(
    `[check-workflows] Checked ${report.filesChecked} workflow(s): ${passed} passed, ${violations} violation(s), ${unavailable} unavailable.\n`,
  );
  process.exit(report.passed ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(process.argv.slice(2));
}

import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const SOURCE_PARENT_DIRS = Object.freeze(["packages", "crates"]);

export const DOCS_ONLY_SAMPLES = Object.freeze([
  "docs/CI_SECURITY.md",
  "docs/DEVELOPMENT.md",
  "README.md",
  "CHANGELOG.md",
]);

export const DOCS_SKIP_REASON =
  "Docs-only PRs do not touch packages/**, crates/**, dependency manifests, or security test scripts, so security-audit.yml skips browser regressions by design.";

function stripQuotesAndComment(rawLine) {
  const trimmed = rawLine.trim();
  const noComment = trimmed.replace(/\s+#.*$/, "").trim();
  if (
    noComment.length >= 2 &&
    ((noComment[0] === '"' && noComment.at(-1) === '"') ||
      (noComment[0] === "'" && noComment.at(-1) === "'"))
  ) {
    return noComment.slice(1, -1);
  }
  return noComment;
}

function getIndent(rawLine) {
  return rawLine.length - rawLine.trimStart().length;
}

function findBlockEnd(lines, startIdx, indent) {
  for (let j = startIdx; j < lines.length; j++) {
    const next = lines[j];
    if (!next.trim() || next.trim().startsWith("#")) continue;
    if (getIndent(next) <= indent) return j;
  }
  return lines.length;
}

function findChildBlock(lines, startIdx, endIdx, parentIndent, key) {
  const keyRe = new RegExp(`^${key}\\s*:`);
  for (let i = startIdx; i < endIdx; i++) {
    const raw = lines[i];
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    const indent = getIndent(raw);
    if (indent <= parentIndent) break;
    if (keyRe.test(raw.trim())) {
      return { start: i + 1, end: findBlockEnd(lines, i + 1, indent), indent };
    }
  }
  return null;
}

/**
 * Extracts `on.pull_request.paths` entries from a GitHub Actions workflow YAML string.
 */
export function parsePullRequestPaths(workflowYaml) {
  if (typeof workflowYaml !== "string" || !workflowYaml.trim()) return [];
  const lines = workflowYaml.split(/\r?\n/);
  const onIdx = lines.findIndex((line) => getIndent(line) === 0 && /^on\s*:/.test(line.trim()));
  if (onIdx < 0) return [];
  let onEnd = lines.length;
  for (let i = onIdx + 1; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    if (getIndent(raw) === 0) {
      onEnd = i;
      break;
    }
  }
  const prBlock =
    findChildBlock(lines, onIdx + 1, onEnd, 0, "pull_request") ??
    findChildBlock(lines, onIdx + 1, onEnd, 0, "push");
  if (!prBlock) return [];
  const pathsBlock = findChildBlock(lines, prBlock.start, prBlock.end, prBlock.indent, "paths");
  if (!pathsBlock) return [];

  const paths = [];
  for (let i = pathsBlock.start; i < pathsBlock.end; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed.startsWith("-")) continue;
    const entry = stripQuotesAndComment(trimmed.slice(1));
    if (entry) paths.push(entry);
  }
  return paths;
}

function globToRegExp(pattern) {
  let regex = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        i += 1;
        if (pattern[i + 1] === "/") {
          i += 1;
          regex += "(?:.+/)?";
        } else {
          regex += ".*";
        }
      } else {
        regex += "[^/]*";
      }
    } else if (ch === "?") {
      regex += "[^/]";
    } else {
      regex += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  regex += "$";
  return new RegExp(regex);
}

/**
 * Matches a repository-relative POSIX path against a workflow path filter pattern.
 */
export function matchesWorkflowPath(pattern, filePath) {
  const normalizedPattern = String(pattern).replaceAll("\\", "/").trim();
  const normalizedFile = String(filePath).replaceAll("\\", "/").trim();
  if (!normalizedPattern || !normalizedFile) return false;
  return globToRegExp(normalizedPattern).test(normalizedFile);
}

/**
 * Lists actual top-level workspace source folders under `packages/` and `crates/`.
 */
export function discoverSourceFolders(rootDir, parents = SOURCE_PARENT_DIRS) {
  const folders = [];
  for (const parent of parents) {
    const parentAbs = join(rootDir, parent);
    if (!existsSync(parentAbs)) continue;
    const entries = readdirSync(parentAbs, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => `${parent}/${entry.name}`)
      .sort();
    folders.push(...entries);
  }
  return folders.sort();
}

function findStaleSourcePatterns(paths, sourceFolders, parents) {
  const stale = [];
  for (const pattern of paths) {
    const prefix = parents.find((p) => pattern.startsWith(`${p}/`));
    if (!prefix) continue;
    const sampleRest = pattern.slice(prefix.length + 1);
    const firstSeg = sampleRest.split("/")[0] ?? "";
    if (!firstSeg || firstSeg.includes("*")) continue;
    const exactFolder = `${prefix}/${firstSeg}`;
    if (!sourceFolders.includes(exactFolder)) {
      stale.push(pattern);
    }
  }
  return stale;
}

/**
 * Verifies PR path trigger coverage matches actual source folders and skips docs-only PRs (#1270).
 */
export function checkPrPathCoverage({
  workflowYaml,
  sourceFolders,
  parents = SOURCE_PARENT_DIRS,
  docsOnlySamples = DOCS_ONLY_SAMPLES,
}) {
  const paths = parsePullRequestPaths(workflowYaml);
  const uncoveredFolders = sourceFolders.filter((folder) => {
    const probe = folder.startsWith("crates/") ? `${folder}/src/lib.rs` : `${folder}/src/index.ts`;
    return !paths.some((pattern) => matchesWorkflowPath(pattern, probe));
  });
  const stalePatterns = findStaleSourcePatterns(paths, sourceFolders, parents);
  const matchedDocsSamples = docsOnlySamples.filter((docPath) =>
    paths.some((pattern) => matchesWorkflowPath(pattern, docPath)),
  );
  const passed =
    paths.length > 0 &&
    sourceFolders.length > 0 &&
    uncoveredFolders.length === 0 &&
    stalePatterns.length === 0 &&
    matchedDocsSamples.length === 0;
  return {
    passed,
    paths,
    sourceFolders,
    uncoveredFolders,
    stalePatterns,
    matchedDocsSamples,
    skipReason: DOCS_SKIP_REASON,
  };
}

/**
 * Formats a concise, privacy-safe summary of PR path coverage and docs-only skip behavior.
 */
export function formatPrPathCoverageMarkdown(report) {
  const lines = [
    "### Security Regression PR Path Coverage",
    "",
    `- Status: **${report.passed ? "PASSED" : "FAILED"}**`,
    `- Trigger patterns configured: ${report.paths.length}`,
    `- Source folders checked: ${report.sourceFolders.length} (${report.sourceFolders.join(", ") || "none"})`,
    `- Uncovered source folders: ${report.uncoveredFolders.length > 0 ? report.uncoveredFolders.join(", ") : "none"}`,
    `- Stale source patterns: ${report.stalePatterns.length > 0 ? report.stalePatterns.join(", ") : "none"}`,
    `- Docs-only samples wrongly triggering workflow: ${report.matchedDocsSamples.length > 0 ? report.matchedDocsSamples.join(", ") : "none"}`,
    `- Docs-only PR behavior: ${report.skipReason}`,
  ];
  return `${lines.join("\n")}\n`;
}

function parseCliArgs(argv) {
  const root = process.cwd();
  let workflowPath = join(root, ".github/workflows/security-audit.yml");
  let rootDir = root;
  let stepSummary = false;

  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--workflow" && argv[i + 1]) {
      workflowPath = argv[++i];
    } else if (argv[i] === "--root" && argv[i + 1]) {
      rootDir = argv[++i];
    } else if (argv[i] === "--step-summary") {
      stepSummary = true;
    }
  }
  return { workflowPath, rootDir, stepSummary };
}

function runCli(argv) {
  const args = parseCliArgs(argv);
  if (!existsSync(args.workflowPath)) {
    process.stderr.write("[check-pr-path-coverage] workflow file missing.\n");
    process.exit(1);
  }
  const workflowYaml = readFileSync(args.workflowPath, "utf8");
  const sourceFolders = discoverSourceFolders(args.rootDir);
  const report = checkPrPathCoverage({ workflowYaml, sourceFolders });
  const markdown = formatPrPathCoverageMarkdown(report);
  process.stdout.write(markdown);
  if (args.stepSummary && process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
  }
  process.exit(report.passed ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(process.argv.slice(2));
}

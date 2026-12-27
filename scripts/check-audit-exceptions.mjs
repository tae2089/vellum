import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Checks whether a value is a valid calendar date formatted as YYYY-MM-DD.
 */
export function isValidIsoDate(value) {
  if (typeof value !== "string" || !ISO_DATE_RE.test(value)) {
    return false;
  }
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

function collectAdvisoriesIgnoreBlock(tomlText) {
  let inAdvisories = false;
  let collecting = false;
  const collected = [];

  for (const rawLine of tomlText.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    if (line.startsWith("[") && line.endsWith("]")) {
      inAdvisories = line === "[advisories]";
      collecting = false;
      continue;
    }
    if (!inAdvisories) continue;
    if (!collecting) {
      if (!/^ignore\s*=/.test(line)) continue;
      collecting = true;
      collected.push(line.slice(line.indexOf("=") + 1));
    } else {
      collected.push(line);
    }
    if (line.includes("]")) break;
  }

  return collected.join(" ");
}

/**
 * Extracts active ignore advisory IDs from `.cargo/audit.toml` (`[advisories].ignore`).
 */
export function parseCargoAuditIgnoreIds(tomlText) {
  if (typeof tomlText !== "string" || tomlText.length === 0) return [];
  const block = collectAdvisoriesIgnoreBlock(tomlText);
  const start = block.indexOf("[");
  const end = block.indexOf("]");
  if (start < 0 || end < start) return [];

  const inner = block.slice(start + 1, end);
  return [...inner.matchAll(/["']([^"']+)["']/g)].map((m) => m[1].trim()).filter(Boolean);
}

function parseYamlListItem(trimmed) {
  if (!trimmed.startsWith("-")) return "";
  return trimmed
    .slice(1)
    .trim()
    .replace(/^["']|["']$/g, "");
}

function stepYamlListState(state, rawLine, sectionName, keyName) {
  const trimmed = rawLine.replace(/#.*$/, "").trim();
  if (!trimmed) return { state, item: "" };
  const indent = rawLine.length - rawLine.trimStart().length;

  if (indent === 0 && trimmed.endsWith(":")) {
    return { state: { inSection: trimmed === `${sectionName}:`, inKey: false }, item: "" };
  }
  if (!state.inSection) return { state, item: "" };
  if (indent === 2 && trimmed.startsWith(`${keyName}:`)) {
    return { state: { inSection: true, inKey: true }, item: "" };
  }
  if (indent <= 2) {
    return { state: { inSection: true, inKey: false }, item: "" };
  }
  return { state, item: state.inKey ? parseYamlListItem(trimmed) : "" };
}

function extractYamlListSection(yamlText, sectionName, keyName) {
  if (typeof yamlText !== "string" || yamlText.length === 0) return [];
  let state = { inSection: false, inKey: false };
  const items = [];

  for (const rawLine of yamlText.split(/\r?\n/)) {
    const next = stepYamlListState(state, rawLine, sectionName, keyName);
    state = next.state;
    if (next.item) items.push(next.item);
  }
  return items;
}

/**
 * Extracts active npm audit ignore IDs from package.json and pnpm-workspace.yaml.
 */
export function parseNpmAuditIgnoreIds(rootPkg, workspaceYamlText = "") {
  const pkgAudit = rootPkg?.pnpm?.auditConfig ?? {};
  const fromPkg = [
    ...(Array.isArray(pkgAudit.ignoreCves) ? pkgAudit.ignoreCves : []),
    ...(Array.isArray(pkgAudit.ignoreGhsas) ? pkgAudit.ignoreGhsas : []),
  ];
  const fromYaml = [
    ...extractYamlListSection(workspaceYamlText, "auditConfig", "ignoreCves"),
    ...extractYamlListSection(workspaceYamlText, "auditConfig", "ignoreGhsas"),
  ];
  return [...new Set([...fromPkg, ...fromYaml].map((id) => String(id).trim()).filter(Boolean))];
}

function makeKey(ecosystem, id) {
  return `${String(ecosystem).trim().toLowerCase()}:${String(id).trim()}`;
}

function readNonEmpty(value, fallback) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : fallback;
}

function evaluateRegistryEntry(entry, referenceDate) {
  const hasOwner = typeof entry.ownerRole === "string" && entry.ownerRole.trim().length > 0;
  const hasApproval = typeof entry.approvalRef === "string" && entry.approvalRef.trim().length > 0;
  const expiry = typeof entry.reviewExpiresAt === "string" ? entry.reviewExpiresAt.trim() : "";

  if (!hasOwner || !hasApproval) {
    return {
      status: "missing_metadata",
      reviewRequired: true,
      reviewExpiresAt: isValidIsoDate(expiry) ? expiry : "missing",
      nextAction: "add_metadata",
    };
  }
  if (!isValidIsoDate(expiry)) {
    return {
      status: "missing_expiry",
      reviewRequired: true,
      reviewExpiresAt: "missing",
      nextAction: "review_required",
    };
  }
  if (expiry < referenceDate) {
    return {
      status: "expired",
      reviewRequired: true,
      reviewExpiresAt: expiry,
      nextAction: "review_required",
    };
  }
  if (expiry === referenceDate) {
    return {
      status: "due_today",
      reviewRequired: true,
      reviewExpiresAt: expiry,
      nextAction: "review_required",
    };
  }
  return {
    status: "valid",
    reviewRequired: false,
    reviewExpiresAt: expiry,
    nextAction: "keep",
  };
}

function indexRegistry(registryExceptions) {
  const map = new Map();
  const duplicates = [];

  for (const entry of registryExceptions) {
    const ecosystem = String(entry.ecosystem ?? "").trim();
    const id = String(entry.id ?? "").trim();
    const key = makeKey(ecosystem, id);
    if (map.has(key)) {
      duplicates.push({ key, ecosystem, id });
    } else {
      map.set(key, entry);
    }
  }
  return { map, duplicates };
}

function buildActiveItem(key, active, entry, referenceDate) {
  if (!entry) {
    return {
      key,
      ecosystem: active.ecosystem,
      id: active.id,
      ownerRole: "missing",
      approvalRef: "missing",
      reviewExpiresAt: "missing",
      status: "missing_metadata",
      reviewRequired: true,
      nextAction: "add_metadata",
    };
  }
  return {
    key,
    ecosystem: active.ecosystem,
    id: active.id,
    ownerRole: readNonEmpty(entry.ownerRole, "missing"),
    approvalRef: readNonEmpty(entry.approvalRef, "missing"),
    ...evaluateRegistryEntry(entry, referenceDate),
  };
}

function buildStaleItem(key, entry) {
  return {
    key,
    ecosystem: String(entry.ecosystem ?? "").trim(),
    id: String(entry.id ?? "").trim(),
    ownerRole: readNonEmpty(entry.ownerRole, "missing"),
    approvalRef: readNonEmpty(entry.approvalRef, "missing"),
    reviewExpiresAt: isValidIsoDate(entry.reviewExpiresAt) ? entry.reviewExpiresAt : "missing",
    status: "stale_registry",
    reviewRequired: true,
    nextAction: "remove_stale_entry",
  };
}

function buildDuplicateItem(dup) {
  return {
    key: dup.key,
    ecosystem: dup.ecosystem,
    id: dup.id,
    ownerRole: "duplicate",
    approvalRef: "duplicate",
    reviewExpiresAt: "n/a",
    status: "duplicate_metadata",
    reviewRequired: true,
    nextAction: "deduplicate_entry",
  };
}

/**
 * Cross-checks active audit exceptions against registry metadata and expiry date (#1105).
 * Never auto-extends expired entries and never emits internal judgment text.
 */
export function checkAuditExceptions({
  activeExceptions = [],
  registryExceptions = [],
  referenceDate,
}) {
  if (!isValidIsoDate(referenceDate)) {
    throw new Error(`Invalid reference date: expected YYYY-MM-DD, received "${referenceDate}"`);
  }

  const activeSet = new Map();
  for (const active of activeExceptions) {
    const ecosystem = String(active.ecosystem ?? "").trim();
    const id = String(active.id ?? "").trim();
    activeSet.set(makeKey(ecosystem, id), { ecosystem, id });
  }

  const { map: registryMap, duplicates } = indexRegistry(registryExceptions);
  const sortByKey = ([a], [b]) => a.localeCompare(b);

  const activeItems = [...activeSet.entries()]
    .sort(sortByKey)
    .map(([key, active]) => buildActiveItem(key, active, registryMap.get(key), referenceDate));
  const staleItems = [...registryMap.entries()]
    .sort(sortByKey)
    .filter(([key]) => !activeSet.has(key))
    .map(([key, entry]) => buildStaleItem(key, entry));
  const items = [...activeItems, ...staleItems, ...duplicates.map(buildDuplicateItem)];
  const failureCount = items.filter((item) => item.reviewRequired).length;

  return {
    schemaVersion: 1,
    referenceDate,
    total: items.length,
    passed: failureCount === 0,
    failureCount,
    items,
  };
}

/**
 * Formats exception expiry verification results for public logs without internal rationale.
 */
export function formatAuditExceptionsSummary(result) {
  const lines = [
    `Audit exception check (${result.referenceDate}): ${result.passed ? "PASSED" : "FAILED"} (${result.total} checked, ${result.failureCount} review required)`,
  ];
  if (result.items.length === 0) {
    lines.push("No active or registered exceptions.");
    return lines.join("\n");
  }
  for (const item of result.items) {
    const flag = item.reviewRequired ? "REVIEW_REQUIRED" : "OK";
    lines.push(
      `- ${item.key} | status=${item.status} | expires=${item.reviewExpiresAt} | owner=${item.ownerRole} | ref=${item.approvalRef} | ${flag} | action=${item.nextAction}`,
    );
  }
  return lines.join("\n");
}

function readArgValue(argv, flag) {
  const idx = argv.indexOf(flag);
  if (idx >= 0 && argv[idx + 1]) return argv[idx + 1];
  return undefined;
}

function runCli(argv) {
  const root = process.cwd();
  const dateArg = readArgValue(argv, "--date") ?? new Date().toISOString().slice(0, 10);
  const cargoAuditPath = readArgValue(argv, "--cargo-audit") ?? join(root, ".cargo/audit.toml");
  const pkgPath = readArgValue(argv, "--package-json") ?? join(root, "package.json");
  const workspacePath = readArgValue(argv, "--workspace-yaml") ?? join(root, "pnpm-workspace.yaml");
  const registryPath =
    readArgValue(argv, "--registry") ?? join(root, "scripts/audit-exceptions.json");

  const cargoIds = existsSync(cargoAuditPath)
    ? parseCargoAuditIgnoreIds(readFileSync(cargoAuditPath, "utf8"))
    : [];
  const rootPkg = existsSync(pkgPath) ? JSON.parse(readFileSync(pkgPath, "utf8")) : {};
  const workspaceText = existsSync(workspacePath) ? readFileSync(workspacePath, "utf8") : "";
  const npmIds = parseNpmAuditIgnoreIds(rootPkg, workspaceText);

  const activeExceptions = [
    ...cargoIds.map((id) => ({ ecosystem: "cargo", id })),
    ...npmIds.map((id) => ({ ecosystem: "npm", id })),
  ];
  const registryData = existsSync(registryPath)
    ? JSON.parse(readFileSync(registryPath, "utf8"))
    : { exceptions: [] };

  const result = checkAuditExceptions({
    activeExceptions,
    registryExceptions: Array.isArray(registryData.exceptions) ? registryData.exceptions : [],
    referenceDate: dateArg,
  });

  const outPath = readArgValue(argv, "--out");
  if (outPath) {
    writeFileSync(outPath, `${JSON.stringify(result, null, 2)}\n`, "utf8");
  }
  if (argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatAuditExceptionsSummary(result)}\n`);
  }
  process.exit(result.passed ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(process.argv.slice(2));
}

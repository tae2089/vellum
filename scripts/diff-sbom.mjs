import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

export function validateSbomShape(sbom, label) {
  const reasons = [];
  if (!isPlainObject(sbom)) {
    return [`${label}: SBOM must be a JSON object`];
  }
  if (sbom.bomFormat !== "VellumSBOM") {
    reasons.push(`${label}: invalid or missing bomFormat (expected "VellumSBOM")`);
  }
  if (!isNonEmptyString(sbom.specVersion)) {
    reasons.push(`${label}: missing required field 'specVersion'`);
  }
  if (!isNonEmptyString(sbom.releaseVersion)) {
    reasons.push(`${label}: missing required field 'releaseVersion'`);
  }
  if (!Array.isArray(sbom.components)) {
    reasons.push(`${label}: missing required array 'components'`);
    return reasons;
  }
  for (let i = 0; i < sbom.components.length; i++) {
    const comp = sbom.components[i];
    if (!isPlainObject(comp)) {
      reasons.push(`${label}: component[${i}] must be an object`);
      continue;
    }
    if (!isNonEmptyString(comp.ecosystem)) {
      reasons.push(`${label}: component[${i}] missing required field 'ecosystem'`);
    }
    if (!isNonEmptyString(comp.name)) {
      reasons.push(`${label}: component[${i}] missing required field 'name'`);
    }
    if (!isNonEmptyString(comp.version)) {
      reasons.push(`${label}: component[${i}] missing required field 'version'`);
    }
  }
  return reasons;
}

function indexByEcosystemAndName(components) {
  const ecosystems = new Map();
  for (const comp of components) {
    const eco = comp.ecosystem.trim();
    const name = comp.name.trim();
    const version = comp.version.trim();
    let byName = ecosystems.get(eco);
    if (!byName) {
      byName = new Map();
      ecosystems.set(eco, byName);
    }
    let versionSet = byName.get(name);
    if (!versionSet) {
      versionSet = new Set();
      byName.set(name, versionSet);
    }
    versionSet.add(version);
  }
  return ecosystems;
}

function diffPackageVersions(name, baseSet, candSet) {
  const onlyBase = [...(baseSet ?? [])].filter((v) => !candSet?.has(v)).sort();
  const onlyCand = [...(candSet ?? [])].filter((v) => !baseSet?.has(v)).sort();
  if (onlyBase.length === 0 && onlyCand.length === 0) {
    return { added: [], removed: [], changed: [] };
  }
  if (onlyBase.length === 1 && onlyCand.length === 1) {
    return {
      added: [],
      removed: [],
      changed: [{ name, from: onlyBase[0], to: onlyCand[0] }],
    };
  }
  return {
    added: onlyCand.map((version) => ({ name, version })),
    removed: onlyBase.map((version) => ({ name, version })),
    changed: [],
  };
}

function diffEcosystem(baseNames, candNames) {
  const allNames = new Set([...(baseNames?.keys() ?? []), ...(candNames?.keys() ?? [])]);
  const added = [];
  const removed = [];
  const changed = [];
  for (const name of [...allNames].sort()) {
    const delta = diffPackageVersions(name, baseNames?.get(name), candNames?.get(name));
    added.push(...delta.added);
    removed.push(...delta.removed);
    changed.push(...delta.changed);
  }
  return { added, removed, changed };
}

function makeUnavailable(reasons) {
  return {
    status: "unavailable",
    verdictKo: "비교 불가",
    verdictEn: "comparison unavailable",
    baselineVersion: null,
    candidateVersion: null,
    summary: null,
    totalChanges: null,
    ecosystems: {},
    reasons,
  };
}

export function diffSboms(baseline, candidate) {
  const reasons = [
    ...validateSbomShape(baseline, "baseline"),
    ...validateSbomShape(candidate, "candidate"),
  ];
  if (reasons.length > 0) return makeUnavailable(reasons);

  const baseIdx = indexByEcosystemAndName(baseline.components);
  const candIdx = indexByEcosystemAndName(candidate.components);
  const allEcosystems = [...new Set([...baseIdx.keys(), ...candIdx.keys()])].sort();

  const ecosystems = {};
  let addedCount = 0;
  let removedCount = 0;
  let changedCount = 0;

  for (const eco of allEcosystems) {
    const delta = diffEcosystem(baseIdx.get(eco), candIdx.get(eco));
    ecosystems[eco] = delta;
    addedCount += delta.added.length;
    removedCount += delta.removed.length;
    changedCount += delta.changed.length;
  }

  const totalChanges = addedCount + removedCount + changedCount;
  return {
    status: totalChanges === 0 ? "unchanged" : "changed",
    verdictKo: totalChanges === 0 ? "변경 없음" : "변경 있음",
    verdictEn: totalChanges === 0 ? "no changes" : "changes detected",
    baselineVersion: baseline.releaseVersion,
    candidateVersion: candidate.releaseVersion,
    summary: {
      added: addedCount,
      removed: removedCount,
      changed: changedCount,
      total: totalChanges,
    },
    totalChanges,
    ecosystems,
    reasons: [],
  };
}

export function formatSbomDiff(result) {
  if (result.status === "unavailable") {
    const lines = [`[sbom-diff] ${result.verdictKo} (${result.verdictEn})`];
    for (const reason of result.reasons) lines.push(`  - ${reason}`);
    return `${lines.join("\n")}\n`;
  }
  const lines = [
    `[sbom-diff] ${result.baselineVersion} -> ${result.candidateVersion}: ${result.verdictKo} (${result.verdictEn})`,
    `  summary: +${result.summary.added} added, -${result.summary.removed} removed, ~${result.summary.changed} changed`,
  ];
  for (const [eco, delta] of Object.entries(result.ecosystems)) {
    const count = delta.added.length + delta.removed.length + delta.changed.length;
    if (count === 0) continue;
    lines.push(`  [${eco}]`);
    for (const item of delta.added) lines.push(`    + ${item.name}@${item.version}`);
    for (const item of delta.removed) lines.push(`    - ${item.name}@${item.version}`);
    for (const item of delta.changed) lines.push(`    ~ ${item.name}: ${item.from} -> ${item.to}`);
  }
  return `${lines.join("\n")}\n`;
}

function readJsonArg(filePath, label) {
  if (!filePath || !existsSync(filePath)) {
    return { ok: false, reason: `${label}: file missing or unreadable` };
  }
  try {
    return { ok: true, value: JSON.parse(readFileSync(filePath, "utf8")) };
  } catch {
    return { ok: false, reason: `${label}: malformed JSON` };
  }
}

function parseCliArgs(argv) {
  const getFlag = (name) => {
    const idx = argv.indexOf(name);
    return idx >= 0 ? argv[idx + 1] : undefined;
  };
  return {
    baselinePath: getFlag("--baseline"),
    candidatePath: getFlag("--candidate"),
    json: argv.includes("--json"),
  };
}

function runCli() {
  const args = parseCliArgs(process.argv.slice(2));
  const baseRead = readJsonArg(args.baselinePath, "baseline");
  const candRead = readJsonArg(args.candidatePath, "candidate");
  const loadErrors = [];
  if (!baseRead.ok) loadErrors.push(baseRead.reason);
  if (!candRead.ok) loadErrors.push(candRead.reason);

  const result =
    loadErrors.length > 0 ? makeUnavailable(loadErrors) : diffSboms(baseRead.value, candRead.value);

  if (args.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(formatSbomDiff(result));
  }
  if (result.status === "unavailable") process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli();
}

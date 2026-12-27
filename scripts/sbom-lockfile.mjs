import { posix } from "node:path";

export function stripYamlQuotes(raw) {
  const trimmed = raw.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith("'") && trimmed.endsWith("'")) ||
      (trimmed.startsWith('"') && trimmed.endsWith('"')))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function stripPeerSuffix(rawVersion) {
  const unquoted = stripYamlQuotes(rawVersion);
  const parenIdx = unquoted.indexOf("(");
  return parenIdx >= 0 ? unquoted.slice(0, parenIdx) : unquoted;
}

function splitKeyValue(line) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;
  const quotedEnd =
    trimmed.startsWith("'") || trimmed.startsWith('"') ? trimmed.indexOf(trimmed[0], 1) : -1;
  const colonIdx = quotedEnd >= 0 ? trimmed.indexOf(":", quotedEnd + 1) : trimmed.indexOf(":");
  if (colonIdx < 0) return null;
  const key = stripYamlQuotes(trimmed.slice(0, colonIdx));
  const value = stripYamlQuotes(trimmed.slice(colonIdx + 1));
  return { key, value };
}

function leadingSpaces(line) {
  let count = 0;
  while (count < line.length && line[count] === " ") count += 1;
  return count;
}

function applyImporterField(state, line, indent) {
  const kv = splitKeyValue(line);
  if (!kv) return;
  if (indent === 2) {
    state.currentImporter = kv.key;
    state.importers[kv.key] = {
      dependencies: {},
      optionalDependencies: {},
      devDependencies: {},
    };
    state.currentSection = "";
    state.currentDep = "";
    return;
  }
  if (!state.currentImporter) return;
  const imp = state.importers[state.currentImporter];
  if (indent === 4) {
    state.currentSection = kv.key in imp ? kv.key : "";
    state.currentDep = "";
    return;
  }
  if (indent === 6 && state.currentSection) {
    state.currentDep = kv.key;
    imp[state.currentSection][kv.key] = { specifier: "", version: kv.value };
    return;
  }
  if (indent === 8 && state.currentSection && state.currentDep) {
    const target = imp[state.currentSection][state.currentDep];
    if (kv.key === "specifier" || kv.key === "version") target[kv.key] = kv.value;
  }
}

function applySnapshotField(state, line, indent) {
  const kv = splitKeyValue(line);
  if (!kv) return;
  if (indent === 2) {
    state.currentSnap = kv.key;
    state.snapshots[kv.key] = { dependencies: {}, optionalDependencies: {} };
    state.currentSection = "";
    return;
  }
  if (!state.currentSnap) return;
  const snap = state.snapshots[state.currentSnap];
  if (indent === 4) {
    state.currentSection = kv.key in snap ? kv.key : "";
    return;
  }
  if (indent === 6 && state.currentSection && kv.value) {
    snap[state.currentSection][kv.key] = kv.value;
  }
}

export function parsePnpmLock(lockText) {
  const state = {
    topSection: "",
    currentImporter: "",
    currentSnap: "",
    currentSection: "",
    currentDep: "",
    importers: {},
    snapshots: {},
  };

  for (const rawLine of lockText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const indent = leadingSpaces(rawLine);
    if (indent === 0) {
      const kv = splitKeyValue(rawLine);
      state.topSection = kv ? kv.key : "";
      state.currentImporter = "";
      state.currentSnap = "";
      state.currentSection = "";
      state.currentDep = "";
      continue;
    }
    if (state.topSection === "importers") {
      applyImporterField(state, rawLine, indent);
    } else if (state.topSection === "snapshots") {
      applySnapshotField(state, rawLine, indent);
    }
  }

  return { importers: state.importers, snapshots: state.snapshots };
}

export function resolveSnapshotEntry(snapshots, name, rawVersion) {
  const exact = stripPeerSuffix(rawVersion);
  const fullKey = `${name}@${stripYamlQuotes(rawVersion)}`;
  if (Object.hasOwn(snapshots, fullKey)) return { key: fullKey, entry: snapshots[fullKey], exact };
  const plainKey = `${name}@${exact}`;
  if (Object.hasOwn(snapshots, plainKey)) {
    return { key: plainKey, entry: snapshots[plainKey], exact };
  }
  return { key: plainKey, entry: null, exact };
}

function enqueueSnapshotDeps(queue, visited, snapshots, name, rawVersion, scope, depth) {
  const { key, entry } = resolveSnapshotEntry(snapshots, name, rawVersion);
  if (visited.has(key) || !entry) return;
  visited.add(key);
  for (const [depName, depVer] of Object.entries(entry.dependencies ?? {})) {
    queue.push({ name: depName, rawVersion: depVer, scope, depth: depth + 1 });
  }
  for (const [depName, depVer] of Object.entries(entry.optionalDependencies ?? {})) {
    queue.push({
      name: depName,
      rawVersion: depVer,
      scope: scope === "dev" ? "dev" : "optional",
      depth: depth + 1,
    });
  }
}

function enqueueDepEntry(queue, impPath, depName, rawVer, ctx) {
  if (!rawVer) return;
  if (rawVer.startsWith("link:")) {
    const targetPath = posix.normalize(posix.join(impPath, rawVer.slice(5)));
    const wsPkg = ctx.workspacePkgsByPath.get(targetPath);
    if (!wsPkg) return;
    queue.push({
      name: wsPkg.name,
      rawVersion: wsPkg.version,
      scope: ctx.depthOffset === 0 ? ctx.scope : ctx.itemScope,
      depth: ctx.depthOffset,
      isWorkspace: true,
      targetPath,
    });
    return;
  }
  const resolvedScope =
    ctx.depthOffset === 0 ? ctx.itemScope : ctx.scope === "dev" ? "dev" : ctx.itemScope;
  queue.push({
    name: depName,
    rawVersion: rawVer,
    scope: resolvedScope,
    depth: ctx.depthOffset,
    isWorkspace: false,
  });
}

function getImporterFields(imp, section) {
  if (section === "runtime") {
    return [
      { map: imp.dependencies, itemScope: "runtime" },
      { map: imp.optionalDependencies, itemScope: "optional" },
    ];
  }
  return [{ map: imp.devDependencies, itemScope: "dev" }];
}

function enqueueImporterDeps(queue, visitedImporters, impPath, ctx) {
  if (visitedImporters.has(impPath)) return;
  visitedImporters.add(impPath);
  const imp = ctx.lockData.importers[impPath];
  if (!imp) return;
  for (const { map, itemScope } of getImporterFields(imp, ctx.section)) {
    for (const [depName, info] of Object.entries(map ?? {})) {
      enqueueDepEntry(queue, impPath, depName, info?.version ?? "", { ...ctx, itemScope });
    }
  }
}

export function collectPackageClosure(importerPath, lockData, workspacePkgsByPath, section, scope) {
  const resolved = [];
  const seen = new Set();
  const visitedSnaps = new Set();
  const visitedImporters = new Set();
  const queue = [];
  const baseCtx = { lockData, workspacePkgsByPath, section, scope };

  enqueueImporterDeps(queue, visitedImporters, importerPath, { ...baseCtx, depthOffset: 0 });

  while (queue.length > 0) {
    const item = queue.shift();
    if (!item) break;
    const exactVersion = stripPeerSuffix(item.rawVersion);
    const id = `${item.name}@${exactVersion}`;
    if (!seen.has(id)) {
      seen.add(id);
      resolved.push({
        ecosystem: "npm",
        name: item.name,
        version: exactVersion,
        scope: item.scope,
        relation: item.depth === 0 ? "direct" : "transitive",
      });
    }
    if (item.isWorkspace && item.targetPath && section === "runtime") {
      enqueueImporterDeps(queue, visitedImporters, item.targetPath, {
        ...baseCtx,
        depthOffset: item.depth + 1,
      });
    } else if (!item.isWorkspace) {
      enqueueSnapshotDeps(
        queue,
        visitedSnaps,
        lockData.snapshots,
        item.name,
        item.rawVersion,
        item.scope,
        item.depth,
      );
    }
  }

  return resolved.sort(
    (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version),
  );
}

export function parseCargoLockGraph(cargoLockText) {
  const packages = [];
  for (const block of cargoLockText.split("[[package]]").slice(1)) {
    const name = /^name\s*=\s*"([^"]+)"/m.exec(block)?.[1];
    const version = /^version\s*=\s*"([^"]+)"/m.exec(block)?.[1];
    if (!name || !version) continue;
    const depsBlock = /^dependencies\s*=\s*\[([\s\S]*?)\]/m.exec(block)?.[1] ?? "";
    const dependencies = [];
    for (const match of depsBlock.matchAll(/"([^"]+)"/g)) {
      const parts = match[1].trim().split(/\s+/);
      if (parts[0]) dependencies.push({ name: parts[0], version: parts[1] ?? null });
    }
    packages.push({ name, version, dependencies });
  }
  return packages;
}

export function parseCargoDirectDeps(cargoTomlText, sectionName) {
  const escaped = sectionName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const sectionMatch = new RegExp(
    `^\\[${escaped}\\]\\s*$([\\s\\S]*?)(?=^\\[|(?![\\s\\S]))`,
    "m",
  ).exec(cargoTomlText);
  if (!sectionMatch) return [];
  const names = [];
  for (const rawLine of sectionMatch[1].split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const name = /^([A-Za-z0-9_-]+)(?:\.[A-Za-z0-9_-]+)*\s*=/.exec(line)?.[1];
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

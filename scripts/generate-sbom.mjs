import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  collectPackageClosure,
  isSemverRange,
  mergeComponents,
  PUBLISHED_SDK_PACKAGES,
  parseCargoDirectDeps,
  parseCargoLockGraph,
  parsePdfiumPin,
  parsePnpmLock,
  stripPeerSuffix,
  verifySbomCompleteness,
} from "./sbom-utils.mjs";

function indexCargoByName(graph) {
  const byName = new Map();
  for (const pkg of graph) {
    const list = byName.get(pkg.name) ?? [];
    list.push(pkg);
    byName.set(pkg.name, list);
  }
  return byName;
}

function enqueueMatchingCargo(queue, byName, dep, depth) {
  for (const candidate of byName.get(dep.name) ?? []) {
    if (!dep.version || candidate.version === dep.version) {
      queue.push({ pkg: candidate, depth });
    }
  }
}

function collectCargoReachable(graph, rootDeps, overrideDepsByPkg = null) {
  const byName = indexCargoByName(graph);
  const visited = new Set();
  const queue = [];
  for (const dep of rootDeps) {
    enqueueMatchingCargo(queue, byName, dep, dep.depth ?? 0);
  }
  const relations = new Map();
  while (queue.length > 0) {
    const item = queue.shift();
    if (!item) break;
    const key = `${item.pkg.name}\0${item.pkg.version}`;
    if (visited.has(key)) continue;
    visited.add(key);
    relations.set(key, item.depth === 0 ? "direct" : "transitive");
    const allowedSet = overrideDepsByPkg?.get(item.pkg.name);
    for (const next of item.pkg.dependencies) {
      if (!allowedSet || allowedSet.has(next.name)) {
        enqueueMatchingCargo(queue, byName, next, item.depth + 1);
      }
    }
  }
  return relations;
}

export function parseCargoLockPackages(cargoLockText, cargoManifests = null) {
  const graph = parseCargoLockGraph(cargoLockText);
  if (!cargoManifests || cargoManifests.length === 0) {
    return graph
      .map((pkg) => ({
        ecosystem: "cargo",
        name: pkg.name,
        version: pkg.version,
        scope: "unspecified",
      }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
  }

  const runtimeRoots = [];
  const devRoots = [];
  const runtimeDirectNames = new Set();
  const runtimeDepsByPkg = new Map();
  for (const manifest of cargoManifests) {
    const normalDeps = parseCargoDirectDeps(manifest.tomlText, "dependencies");
    const devDeps = parseCargoDirectDeps(manifest.tomlText, "dev-dependencies");
    if (manifest.packageName) {
      runtimeRoots.push({ name: manifest.packageName, depth: 0 });
      runtimeDepsByPkg.set(manifest.packageName, new Set(normalDeps));
    }
    for (const name of normalDeps) {
      runtimeDirectNames.add(name);
      runtimeRoots.push({ name, depth: 0 });
    }
    for (const name of devDeps) {
      devRoots.push({ name, depth: 0 });
    }
  }

  const runtimeMap = collectCargoReachable(graph, runtimeRoots, runtimeDepsByPkg);
  const devMap = collectCargoReachable(graph, devRoots);

  return graph
    .map((pkg) => {
      const key = `${pkg.name}\0${pkg.version}`;
      const isRuntime = runtimeMap.has(key);
      const isDev = devMap.has(key);
      const scope = isRuntime ? "runtime" : isDev ? "dev" : "unspecified";
      const relation = isRuntime
        ? runtimeDirectNames.has(pkg.name) || cargoManifests.some((m) => m.packageName === pkg.name)
          ? "direct"
          : "transitive"
        : isDev
          ? (devMap.get(key) ?? "transitive")
          : "transitive";
      return { ecosystem: "cargo", name: pkg.name, version: pkg.version, scope, relation };
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

export function buildJsDirectDeps(rootPkg, rootImporter = null) {
  const out = [];
  for (const [scope, field] of [
    ["runtime", "dependencies"],
    ["dev", "devDependencies"],
    ["optional", "optionalDependencies"],
  ]) {
    const lockedMap = rootImporter?.[field] ?? {};
    for (const [name, range] of Object.entries(rootPkg[field] ?? {})) {
      const rawLocked = lockedMap[name]?.version;
      const version = rawLocked ? stripPeerSuffix(rawLocked) : String(range);
      out.push({ ecosystem: "npm", name, version, scope, relation: "direct" });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

function buildPeerDeps(pkgJson, importer) {
  const peers = [];
  for (const [name, range] of Object.entries(pkgJson.peerDependencies ?? {})) {
    const devLocked = importer?.devDependencies?.[name]?.version;
    const version = devLocked ? stripPeerSuffix(devLocked) : String(range);
    peers.push({
      ecosystem: "npm",
      name,
      version,
      scope: "peer",
      relation: "direct",
    });
  }
  return peers.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

function buildPublishedEntries(publishedPackages, lockData) {
  const wsByPath = new Map(
    publishedPackages.map((p) => [p.path, { name: p.pkg.name, version: p.pkg.version }]),
  );
  const allComponents = [];
  const entries = [];
  const unresolvedErrors = [];

  for (const item of publishedPackages) {
    const runtimeDeps = collectPackageClosure(item.path, lockData, wsByPath, "runtime", "runtime");
    const devDeps = collectPackageClosure(item.path, lockData, wsByPath, "dev", "dev");
    const peerDeps = buildPeerDeps(item.pkg, lockData.importers[item.path]);

    for (const field of ["dependencies", "optionalDependencies"]) {
      for (const [depName] of Object.entries(item.pkg[field] ?? {})) {
        const found = runtimeDeps.some((d) => d.name === depName && d.relation === "direct");
        if (!found) {
          unresolvedErrors.push(
            `[${item.pkg.name}] declared ${field} entry missing from lockfile: ${depName}`,
          );
        }
      }
    }

    for (const dep of [...runtimeDeps, ...devDeps, ...peerDeps]) {
      allComponents.push(dep);
    }

    entries.push({
      name: item.pkg.name,
      version: item.pkg.version,
      path: item.path,
      runtimeDependencies: runtimeDeps,
      devDependencies: devDeps,
      peerDependencies: peerDeps,
    });
  }

  return { entries, allComponents, unresolvedErrors };
}

export function generateSbomData({
  rootPkg,
  cargoLockText = "",
  pnpmLockText = "",
  publishedPackages = [],
  cargoManifests = null,
  buildWasmShText = "",
  pdfium = null,
}) {
  const lockData = pnpmLockText ? parsePnpmLock(pnpmLockText) : null;
  const rootImporter = lockData?.importers["."] ?? null;
  const components = [
    ...buildJsDirectDeps(rootPkg, rootImporter),
    ...parseCargoLockPackages(cargoLockText, cargoManifests),
  ];

  let publishedEntries = [];
  const unresolvedErrors = [];
  if (lockData && publishedPackages.length > 0) {
    const built = buildPublishedEntries(publishedPackages, lockData);
    publishedEntries = built.entries;
    unresolvedErrors.push(...built.unresolvedErrors);
    components.push(...built.allComponents);
  }

  const pdfiumEntry = pdfium ?? parsePdfiumPin(buildWasmShText);
  if (pdfiumEntry) components.push(pdfiumEntry);

  const merged = mergeComponents(components);
  const sbom = {
    bomFormat: "VellumSBOM",
    specVersion: lockData ? "1.1" : "1.0",
    releaseVersion: rootPkg.version ?? "0.0.0",
    components: merged,
  };
  if (publishedEntries.length > 0) sbom.publishedPackages = publishedEntries;
  if (pdfiumEntry) sbom.pdfium = pdfiumEntry;
  if (unresolvedErrors.length > 0) sbom.unresolvedErrors = unresolvedErrors;
  return sbom;
}

function loadRepoInputs(root) {
  const rootPkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const cargoPath = join(root, "Cargo.lock");
  const cargoLockText = existsSync(cargoPath) ? readFileSync(cargoPath, "utf8") : "";
  const pnpmPath = join(root, "pnpm-lock.yaml");
  const pnpmLockText = existsSync(pnpmPath) ? readFileSync(pnpmPath, "utf8") : "";
  const buildWasmPath = join(root, "native/build-wasm.sh");
  const buildWasmShText = existsSync(buildWasmPath) ? readFileSync(buildWasmPath, "utf8") : "";

  const publishedPackages = PUBLISHED_SDK_PACKAGES.filter((p) =>
    existsSync(join(root, p.path, "package.json")),
  ).map((p) => ({
    path: p.path,
    pkg: JSON.parse(readFileSync(join(root, p.path, "package.json"), "utf8")),
  }));

  const cargoManifests = [
    { packageName: "vellum-core", relPath: "crates/vellum-core/Cargo.toml" },
    { packageName: "vellum-wasm", relPath: "crates/vellum-wasm/Cargo.toml" },
  ]
    .filter((m) => existsSync(join(root, m.relPath)))
    .map((m) => ({
      packageName: m.packageName,
      tomlText: readFileSync(join(root, m.relPath), "utf8"),
    }));

  return {
    rootPkg,
    cargoLockText,
    pnpmLockText,
    buildWasmShText,
    publishedPackages,
    cargoManifests,
  };
}

function failWithErrors(errors) {
  for (const err of errors) console.error(`[sbom-verify] ${err}`);
  process.exit(1);
}

function writeSbomOutput(sbom) {
  const json = `${JSON.stringify(sbom, null, 2)}\n`;
  const outIdx = process.argv.indexOf("--out");
  if (outIdx >= 0 && process.argv[outIdx + 1]) {
    writeFileSync(process.argv[outIdx + 1], json, "utf8");
  } else {
    process.stdout.write(json);
  }
}

function runCli() {
  const inputs = loadRepoInputs(process.cwd());
  const expectedSbom = generateSbomData(inputs);
  const expectedPkgs = expectedSbom.publishedPackages ?? [];
  const checkIdx = process.argv.indexOf("--check");

  if (checkIdx >= 0 && process.argv[checkIdx + 1]) {
    const candidate = JSON.parse(readFileSync(process.argv[checkIdx + 1], "utf8"));
    const result = verifySbomCompleteness(candidate, { expectedPublishedPackages: expectedPkgs });
    if (!result.ok) failWithErrors(result.errors);
    console.log("[sbom-verify] PASSED");
    return;
  }

  if (process.argv.includes("--verify") || expectedSbom.unresolvedErrors?.length) {
    const result = verifySbomCompleteness(expectedSbom, {
      expectedPublishedPackages: expectedPkgs,
    });
    const allErrors = [...(expectedSbom.unresolvedErrors ?? []), ...result.errors];
    if (allErrors.length > 0) failWithErrors(allErrors);
  }

  writeSbomOutput(expectedSbom);
}

export { isSemverRange, verifySbomCompleteness };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli();
}

export {
  collectPackageClosure,
  parseCargoDirectDeps,
  parseCargoLockGraph,
  parsePnpmLock,
  resolveSnapshotEntry,
  stripPeerSuffix,
  stripYamlQuotes,
} from "./sbom-lockfile.mjs";

export const PUBLISHED_SDK_PACKAGES = [
  { name: "@vellum/core", path: "packages/core" },
  { name: "@vellum/ui", path: "packages/ui" },
  { name: "@vellum/react", path: "packages/react" },
  { name: "@vellum/vue", path: "packages/vue" },
];

const SCOPE_RANK = {
  runtime: 5,
  optional: 4,
  peer: 3,
  dev: 2,
  unspecified: 1,
};

const RELATION_RANK = {
  direct: 2,
  transitive: 1,
};

const SEMVER_RANGE_RE = /(?:^[~^<>]=?|\|\||\*|workspace:|link:|file:|git\+|\.[xX]\b|^[xX]$)/;

export function isSemverRange(version) {
  const trimmed = String(version ?? "").trim();
  if (!trimmed) return true;
  if (SEMVER_RANGE_RE.test(trimmed)) return true;
  return trimmed === "latest" || /\s/.test(trimmed);
}

export function parsePdfiumPin(buildWasmShText) {
  if (!buildWasmShText) return null;
  const tag = /^PDFIUM_TAG="([^"]+)"/m.exec(buildWasmShText)?.[1];
  const version = /^PDFIUM_VERSION="([^"]+)"/m.exec(buildWasmShText)?.[1];
  const sha256 = /^PDFIUM_SHA256="([^"]+)"/m.exec(buildWasmShText)?.[1];
  if (!version || !tag) return null;
  const defaultUrl = `https://github.com/bblanchon/pdfium-binaries/releases/download/${tag}/pdfium-wasm.tgz`;
  const urlTemplate = /curl\s+-fsSL\s+"([^"]*pdfium-wasm\.tgz)"/m.exec(buildWasmShText)?.[1];
  const source = urlTemplate ? urlTemplate.replace(/\$\{?PDFIUM_TAG\}?/g, tag) : defaultUrl;
  const entry = {
    ecosystem: "native",
    name: "pdfium",
    version,
    scope: "runtime",
    relation: "direct",
    tag,
    source,
  };
  if (sha256) entry.sha256 = sha256;
  return entry;
}

export function mergeComponents(components) {
  const byKey = new Map();
  for (const comp of components) {
    const key = `${comp.ecosystem}\0${comp.name}\0${comp.version}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { ...comp });
      continue;
    }
    const existingScope = SCOPE_RANK[existing.scope] ?? 0;
    const nextScope = SCOPE_RANK[comp.scope] ?? 0;
    if (nextScope > existingScope) existing.scope = comp.scope;
    const existingRel = RELATION_RANK[existing.relation] ?? 0;
    const nextRel = RELATION_RANK[comp.relation] ?? 0;
    if (nextRel > existingRel) existing.relation = comp.relation;
    for (const extraKey of ["tag", "source", "sha256"]) {
      if (!existing[extraKey] && comp[extraKey]) existing[extraKey] = comp[extraKey];
    }
  }
  return Array.from(byKey.values()).sort(
    (a, b) =>
      a.ecosystem.localeCompare(b.ecosystem) ||
      a.name.localeCompare(b.name) ||
      a.version.localeCompare(b.version),
  );
}

function checkComponentPresence(componentMap, pkgName, dep, errors) {
  const id = `${dep.ecosystem}:${dep.name}@${dep.version}`;
  const found = componentMap.get(`${dep.ecosystem}\0${dep.name}\0${dep.version}`);
  if (!found) {
    errors.push(`[${pkgName}] missing runtime dependency in SBOM components: ${id}`);
    return;
  }
  if (found.scope !== "runtime" && found.scope !== "optional") {
    errors.push(`[${pkgName}] runtime dependency misclassified as ${found.scope}: ${id}`);
  }
  if (isSemverRange(found.version)) {
    errors.push(`[${pkgName}] runtime dependency uses range instead of locked version: ${id}`);
  }
}

function checkPdfiumComponent(components, errors) {
  const pdfiumComp = components.find(
    (c) => c.ecosystem === "native" && c.name === "pdfium" && c.scope === "runtime",
  );
  if (!pdfiumComp) {
    errors.push("[pdfium] missing runtime PDFium component in SBOM");
    return;
  }
  if (!pdfiumComp.version || isSemverRange(pdfiumComp.version)) {
    errors.push("[pdfium] missing or invalid exact PDFium version");
  }
  if (!pdfiumComp.source) {
    errors.push("[pdfium] missing PDFium source/origin");
  }
}

function checkExpectedPackages(expectedPkgs, actualPkgs, componentMap, errors) {
  for (const expected of expectedPkgs) {
    const actual = actualPkgs.get(expected.name);
    if (!actual) {
      errors.push(`[${expected.name}] published SDK package missing from SBOM publishedPackages`);
      continue;
    }
    const actualDepSet = new Set(
      (actual.runtimeDependencies ?? []).map((d) => `${d.ecosystem}\0${d.name}\0${d.version}`),
    );
    for (const dep of expected.runtimeDependencies ?? []) {
      const key = `${dep.ecosystem}\0${dep.name}\0${dep.version}`;
      if (!actualDepSet.has(key)) {
        errors.push(
          `[${expected.name}] missing runtime dependency in publishedPackages: ${dep.ecosystem}:${dep.name}@${dep.version}`,
        );
      }
      checkComponentPresence(componentMap, expected.name, dep, errors);
    }
  }
}

export function verifySbomCompleteness(sbom, context = {}) {
  const errors = [];
  if (!sbom || typeof sbom !== "object" || sbom.bomFormat !== "VellumSBOM") {
    return { ok: false, errors: ["invalid SBOM format (expected VellumSBOM)"] };
  }
  const components = Array.isArray(sbom.components) ? sbom.components : [];
  const componentMap = new Map(
    components.map((c) => [`${c.ecosystem}\0${c.name}\0${c.version}`, c]),
  );

  for (const comp of components) {
    if (comp.scope === "runtime" && isSemverRange(comp.version)) {
      errors.push(
        `[components] runtime component uses range instead of exact version: ${comp.ecosystem}:${comp.name}@${comp.version}`,
      );
    }
  }

  checkPdfiumComponent(components, errors);

  const expectedPkgs = context.expectedPublishedPackages ?? [];
  const actualPkgs = new Map(
    (Array.isArray(sbom.publishedPackages) ? sbom.publishedPackages : []).map((p) => [p.name, p]),
  );
  checkExpectedPackages(expectedPkgs, actualPkgs, componentMap, errors);

  return { ok: errors.length === 0, errors };
}

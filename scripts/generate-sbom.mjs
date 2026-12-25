import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function parseCargoLockPackages(cargoLockText) {
  const pkgs = [];
  for (const block of cargoLockText.split("[[package]]").slice(1)) {
    const name = /^name\s*=\s*"([^"]+)"/m.exec(block)?.[1];
    const version = /^version\s*=\s*"([^"]+)"/m.exec(block)?.[1];
    if (name && version) pkgs.push({ ecosystem: "cargo", name, version, scope: "unspecified" });
  }
  return pkgs.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

export function buildJsDirectDeps(rootPkg) {
  const out = [];
  for (const [scope, field] of [
    ["runtime", "dependencies"],
    ["dev", "devDependencies"],
    ["optional", "optionalDependencies"],
  ]) {
    for (const [name, version] of Object.entries(rootPkg[field] ?? {})) {
      out.push({ ecosystem: "npm", name, version: String(version), scope, relation: "direct" });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function generateSbomData({ rootPkg, cargoLockText }) {
  const components = [...buildJsDirectDeps(rootPkg), ...parseCargoLockPackages(cargoLockText)];
  return {
    bomFormat: "VellumSBOM",
    specVersion: "1.0",
    releaseVersion: rootPkg.version ?? "0.0.0",
    components,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const root = process.cwd();
  const rootPkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const cargoPath = join(root, "Cargo.lock");
  const cargoLockText = existsSync(cargoPath) ? readFileSync(cargoPath, "utf8") : "";
  const sbom = generateSbomData({ rootPkg, cargoLockText });
  const json = `${JSON.stringify(sbom, null, 2)}\n`;
  const outIdx = process.argv.indexOf("--out");
  if (outIdx >= 0 && process.argv[outIdx + 1]) {
    writeFileSync(process.argv[outIdx + 1], json, "utf8");
  } else {
    process.stdout.write(json);
  }
}

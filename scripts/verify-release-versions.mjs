import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { wrappers } from "./sdk-packages.mjs";

const VERDICT_KO = {
  match: "일치",
  mismatch: "불일치",
  unavailable: "확인 불가",
};

export const RELEASE_ARTIFACTS = [
  "sdk-core",
  "sdk-ui",
  ...wrappers.map((name) => `sdk-${name}`),
  "asset-manifest",
  "sbom",
];

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function extractVersion(artifact, data) {
  if (!isPlainObject(data)) return null;
  if (artifact === "asset-manifest") {
    if (!Array.isArray(data.assets) || typeof data.schemaVersion !== "number") return null;
    return isNonEmptyString(data.sdkVersion) ? data.sdkVersion.trim() : null;
  }
  if (artifact === "sbom") {
    if (data.bomFormat !== "VellumSBOM") return null;
    return isNonEmptyString(data.releaseVersion) ? data.releaseVersion.trim() : null;
  }
  return isNonEmptyString(data.version) ? data.version.trim() : null;
}

function evaluateArtifact(artifact, expectedVersion, data) {
  if (!isNonEmptyString(expectedVersion)) {
    return { artifact, verdict: "unavailable", verdictKo: VERDICT_KO.unavailable };
  }
  const actualVersion = extractVersion(artifact, data);
  if (!actualVersion) {
    return { artifact, verdict: "unavailable", verdictKo: VERDICT_KO.unavailable };
  }
  const verdict = actualVersion === expectedVersion.trim() ? "match" : "mismatch";
  return { artifact, verdict, verdictKo: VERDICT_KO[verdict] };
}

export function verifyReleaseVersions({ expectedVersion, artifacts = {} }) {
  const items = RELEASE_ARTIFACTS.map((artifact) =>
    evaluateArtifact(artifact, expectedVersion, artifacts[artifact]),
  );

  const hasExpected = isNonEmptyString(expectedVersion);
  const hasMismatch = items.some((item) => item.verdict === "mismatch");
  const hasUnavailable = !hasExpected || items.some((item) => item.verdict === "unavailable");

  let overall = "match";
  if (hasUnavailable) {
    overall = hasMismatch ? "mismatch" : "unavailable";
  } else if (hasMismatch) {
    overall = "mismatch";
  }

  return {
    ok: hasExpected && !hasMismatch && !hasUnavailable,
    overall,
    overallKo: VERDICT_KO[overall],
    items,
  };
}

export function formatReleaseVersionSummary(result) {
  const lines = result.items.map((item) => `${item.artifact}: ${item.verdict} (${item.verdictKo})`);
  lines.push(`overall: ${result.overall} (${result.overallKo})`);
  return `${lines.join("\n")}\n`;
}

function readJsonOptional(filePath) {
  if (!filePath || !existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function parseCliArgs(argv) {
  const getFlag = (name) => {
    const idx = argv.indexOf(name);
    return idx >= 0 ? argv[idx + 1] : undefined;
  };
  return {
    expected: getFlag("--expected"),
    root: getFlag("--root") ?? process.cwd(),
    corePkg: getFlag("--core-pkg"),
    uiPkg: getFlag("--ui-pkg"),
    ...Object.fromEntries(wrappers.map((name) => [`${name}Pkg`, getFlag(`--${name}-pkg`)])),
    manifest: getFlag("--manifest"),
    sbom: getFlag("--sbom"),
    json: argv.includes("--json"),
  };
}

function runCli() {
  const args = parseCliArgs(process.argv.slice(2));
  const rootPkg = readJsonOptional(join(args.root, "package.json"));
  const expectedVersion = args.expected ?? (isPlainObject(rootPkg) ? rootPkg.version : undefined);

  const artifacts = {
    "sdk-core": readJsonOptional(args.corePkg ?? join(args.root, "packages/core/package.json")),
    "sdk-ui": readJsonOptional(args.uiPkg ?? join(args.root, "packages/ui/package.json")),
    ...Object.fromEntries(
      wrappers.map((name) => [
        `sdk-${name}`,
        readJsonOptional(args[`${name}Pkg`] ?? join(args.root, `packages/${name}/package.json`)),
      ]),
    ),
    "asset-manifest": readJsonOptional(args.manifest),
    sbom: readJsonOptional(args.sbom),
  };

  const result = verifyReleaseVersions({ expectedVersion, artifacts });
  if (args.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(formatReleaseVersionSummary(result));
  }
  if (!result.ok) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli();
}

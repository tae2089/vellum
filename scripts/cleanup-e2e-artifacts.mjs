import { existsSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * Lists (and only with `confirm: true`, removes) per-run E2E diagnostic directories
 * strictly inside `artifactRoot` (#993).
 */
export function cleanupE2eArtifacts(artifactRoot, options = {}) {
  const root = resolve(artifactRoot);
  if (!existsSync(root)) return { root, targets: [], deleted: [] };
  const activeSet = new Set(options.activeRuns ?? []);
  const targets = readdirSync(root)
    .filter((name) => !name.startsWith(".") && !activeSet.has(name))
    .sort()
    .map((name) => join(root, name));
  const deleted = [];
  if (options.confirm === true) {
    for (const target of targets) {
      if (!target.startsWith(`${root}/`)) continue;
      rmSync(target, { recursive: true, force: true });
      deleted.push(target);
    }
  }
  return { root, targets, deleted };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const confirm = process.argv.includes("--confirm");
  const root = join(process.cwd(), "test-results");
  const res = cleanupE2eArtifacts(root, { confirm });
  console.log(
    confirm
      ? `[cleanup-e2e] Deleted ${res.deleted.length} run directories.`
      : `[cleanup-e2e] Dry run: ${res.targets.length} directories eligible (pass --confirm to delete).`,
  );
  for (const t of res.targets) console.log(`  - ${t}`);
}

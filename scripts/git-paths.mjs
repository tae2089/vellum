import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function listGitPaths(args, cwd = process.cwd()) {
  return execFileSync("git", [...args, "-z"], { cwd, encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const changed = listGitPaths(["diff", "--name-only", "--diff-filter=d", "HEAD"]);
  const untracked = listGitPaths(["ls-files", "--others", "--exclude-standard"]);
  const unique = [...new Set([...changed, ...untracked])].sort();
  const editingFile = ".cache/others-editing";
  const prefixes = existsSync(editingFile)
    ? readFileSync(editingFile, "utf8").split(/\r?\n/).filter(Boolean)
    : [];
  const files = unique.filter((file) => !prefixes.some((prefix) => file.startsWith(prefix)));
  if (prefixes.length) {
    console.error(
      `auto-check: skipped ${unique.length - files.length} files other agents are editing`,
    );
  }
  if (files.length) process.stdout.write(`${files.join("\0")}\0`);
}

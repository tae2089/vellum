import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect, it } from "vitest";
import { listGitPaths } from "../../../scripts/git-paths.mjs";

const tracked = 'packages/core/src/인용 "경로".ts';
const deleted = "packages/core/src/deleted.ts";
const untracked = "packages/core/src/공백 파일.ts";
const multiline = "packages/core/src/line\nbreak.ts";
const editing = "packages/core/src/편집 중/working.ts";

function fixture(root: string): void {
  for (const directory of [".omh", ".cache", "scripts", "bin", "packages/core/src/편집 중"]) {
    mkdirSync(join(root, directory), { recursive: true });
  }
  for (const path of [".omh/auto-check.sh", "scripts/git-paths.mjs"]) {
    copyFileSync(new URL(`../../../${path}`, import.meta.url), join(root, path));
  }
  writeFileSync(
    join(root, "scripts/custom-lint.mjs"),
    'console.log("CUSTOM", JSON.stringify(process.argv.slice(2)));\n',
  );
  writeFileSync(
    join(root, "bin/pnpm"),
    '#!/usr/bin/env node\nconsole.log("PNPM", JSON.stringify(process.argv.slice(2)));\n',
    { mode: 0o755 },
  );
  writeFileSync(join(root, ".gitignore"), ".cache/\n");
  writeFileSync(join(root, tracked), "// tracked\n");
  writeFileSync(join(root, deleted), "// deleted\n");
}

it("passes Git path names unchanged and once to the changed-file checks #4293", () => {
  const root = mkdtempSync(join(tmpdir(), "vellum-git-paths-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  try {
    fixture(root);
    git("init", "-q");
    git("add", ".");
    git(
      "-c",
      "user.name=Vellum Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      "fixture",
    );
    writeFileSync(join(root, tracked), "// staged\n");
    git("add", "--", tracked);
    for (const file of [tracked, untracked, multiline, editing]) {
      writeFileSync(join(root, file), "// changed\n");
    }
    rmSync(join(root, deleted));
    writeFileSync(join(root, ".cache/others-editing"), "packages/core/src/편집 중/\n");

    const expected = [tracked, untracked, multiline].sort();
    const env = { ...process.env };
    env.PATH = [join(root, "bin"), process.env.PATH].join(delimiter);
    for (const quotePath of ["true", "false"]) {
      git("config", "core.quotePath", quotePath);
      expect(listGitPaths(["ls-files"], root)).toContain(tracked);
      const output = execFileSync("bash", [".omh/auto-check.sh"], {
        cwd: root,
        encoding: "utf8",
        env,
      });
      const lines = output.split("\n");
      const lint = lines.find((line) => line.startsWith("CUSTOM "));
      const biome = lines.find((line) => line.startsWith("PNPM "));
      expect(lint).toBe(`CUSTOM ${JSON.stringify(expected)}`);
      const args: string[] = JSON.parse(biome?.slice(5) ?? "[]");
      expect(args.slice(args.indexOf("--") + 1)).toEqual(expected);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

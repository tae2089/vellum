import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("applies the script source rules to the wrapper generator #4292", () => {
  const root = mkdtempSync(join(tmpdir(), "vellum-generator-boundary-"));
  const roots = ["scripts", "tools/wrapper-generator"];
  const tooLong = "// line\n".repeat(401);
  try {
    for (const sourceRoot of roots) {
      const path = join(root, sourceRoot);
      mkdirSync(path, { recursive: true });
      writeFileSync(join(path, "Not-Kebab.mjs"), "// too many capitals\n");
      writeFileSync(join(path, "long-source.mjs"), tooLong);
      for (const directory of ["dist", "node_modules", ".cache"]) {
        const ignored = join(path, directory);
        mkdirSync(ignored);
        writeFileSync(join(ignored, "Not-Source.mjs"), tooLong);
      }
    }

    const checker = fileURLToPath(
      new URL("../../../scripts/check-boundaries.mjs", import.meta.url),
    );
    const result = spawnSync(process.execPath, [checker], { cwd: root, encoding: "utf8" });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stderr.match(/\[file-naming-ts\]/g)).toHaveLength(2);
    expect(result.stderr.match(/\[max-file-lines\]/g)).toHaveLength(2);
    for (const sourceRoot of roots) {
      expect(result.stderr).toContain(`[file-naming-ts] ${sourceRoot}/Not-Kebab.mjs`);
      expect(result.stderr).toContain(
        `[max-file-lines] ${sourceRoot}/long-source.mjs has 401 lines`,
      );
    }
    expect(result.stderr).not.toContain("Not-Source.mjs");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

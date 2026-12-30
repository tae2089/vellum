import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("enforces 400 physical lines regardless of terminal LF or CRLF #4291", () => {
  const root = mkdtempSync(join(tmpdir(), "vellum-file-lines-"));
  try {
    const scripts = join(root, "scripts");
    mkdirSync(scripts);
    const overLimit: string[] = [];
    const endings = [
      { name: "lf-terminated", separator: "\n", suffix: "\n" },
      { name: "lf-unterminated", separator: "\n", suffix: "" },
      { name: "crlf-terminated", separator: "\r\n", suffix: "\r\n" },
      { name: "crlf-unterminated", separator: "\r\n", suffix: "" },
    ];
    for (const count of [399, 400, 401]) {
      const lines = Array.from({ length: count }, (_, i) => (i === 10 ? "" : "// code"));
      for (const { name, separator, suffix } of endings) {
        const file = `lines-${count}-${name}.mjs`;
        writeFileSync(join(scripts, file), lines.join(separator) + suffix);
        if (count === 401) overLimit.push(file);
      }
    }
    // One terminated nonempty line followed by 400 real empty lines.
    writeFileSync(join(scripts, "trailing-blank-lines.mjs"), `// code${"\n".repeat(401)}`);
    overLimit.push("trailing-blank-lines.mjs");
    writeFileSync(join(scripts, "empty.mjs"), "");

    const checker = fileURLToPath(
      new URL("../../../scripts/check-boundaries.mjs", import.meta.url),
    );
    const result = spawnSync(process.execPath, [checker], { cwd: root, encoding: "utf8" });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    const errors = result.stderr.split("\n").filter((line) => line.includes("[max-file-lines]"));
    expect(errors).toHaveLength(overLimit.length);
    for (const file of overLimit) expect(result.stderr).toContain(`${file} has 401 lines`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

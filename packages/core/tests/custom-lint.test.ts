import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const cli = fileURLToPath(new URL("../../../scripts/custom-lint.mjs", import.meta.url));
const bad = "packages/core/src/quoted fixture path.ts";
const good = "packages/ui/src/ordinary.ts";

it("checks registered file names in SDK runtime branches and expires exact exceptions #4313", () => {
  const root = mkdtempSync(join(tmpdir(), "vellum-custom-lint-"));
  const write = (file: string, source: string) => {
    const destination = join(root, file);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, source);
  };
  const lint = (...files: string[]) =>
    spawnSync(process.execPath, [cli, ...files], { cwd: root, encoding: "utf8" });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });

  try {
    write(
      "tests/fixtures/MANIFEST.json",
      JSON.stringify({
        fixtures: [{ file: "samples/Korean-Sample.pdf" }, { file: "samples/Second-Sample.pdf" }],
      }),
    );
    const fixtureBranch = [
      'if ("other/KOREAN-SAMPLE.PDF" === options.fileName) {}',
      'switch (options["fileName"]) { case "C:\\\\fixtures\\\\korean-sample.pdf": break; }',
      "const normalized = options.fileName.toLowerCase();",
      'if (normalized.endsWith("korean-sample.pdf")) {}',
      'if (file.name !== "Korean-Sample.pdf") {}',
      'const fixture = "Korean-Sample.pdf";',
      "if (options.fileName === fixture) {}",
    ].join("\n");
    write(bad, fixtureBranch);
    write(
      good,
      [
        'if (options.fileName.toLowerCase().endsWith(".pdf")) {}',
        'if (mimeType === "application/pdf") {}',
        'if (mimeType === "korean-sample.pdf") {}',
        'if (options.fileName === "other-sample.pdf") {}',
        'const docs = `if (fileName === "korean-sample.pdf") {}`;',
        "const normalized = options.fileName.toLowerCase();",
        '{ const normalized = mimeType; if (normalized === "korean-sample.pdf") {} }',
      ].join("\n"),
    );
    write("packages/core/src/example.test.ts", fixtureBranch);
    write("packages/core/src/__fixtures__/example.ts", fixtureBranch);
    write("examples/example.ts", fixtureBranch);
    git("init", "-q");
    git("add", ".");

    const full = lint();
    expect(full.status).toBe(1);
    expect(full.stdout).toContain("5 findings");
    for (const [line, column] of [
      [1, 5],
      [2, 37],
      [4, 25],
      [5, 19],
      [7, 26],
    ]) {
      expect(full.stderr).toContain(`${bad}:${line}:${column}: runtime-fixture-filename`);
    }
    expect(lint(join(root, bad)).stderr).toBe(full.stderr);
    expect(lint(good).status).toBe(0);

    write(
      "scripts/custom-lint-exceptions.json",
      JSON.stringify([
        {
          path: bad,
          line: 1,
          column: 5,
          issue: 4313,
          reason: "Temporary migration",
          rule: "runtime-fixture-filename",
          fixture: "korean-sample.pdf",
        },
      ]),
    );
    expect(lint(bad).stdout).toContain("4 findings");
    write(bad, fixtureBranch.replace("other/KOREAN-SAMPLE.PDF", "other/SECOND-SAMPLE.PDF"));
    const anotherFixture = lint(bad);
    expect(anotherFixture.status).toBe(1);
    expect(anotherFixture.stderr).toContain(
      `${bad}:1:5: runtime-fixture-filename SDK behavior depends on fixture "second-sample.pdf"`,
    );
    expect(anotherFixture.stderr).toContain(
      `${bad}:1:5: runtime-fixture-filename stale exception for #4313`,
    );
    write(bad, "// The exception no longer suppresses a finding.\n");
    const stale = lint();
    expect(stale.status).toBe(1);
    expect(stale.stderr).toContain(
      `${bad}:1:5: runtime-fixture-filename stale exception for #4313`,
    );
    expect(lint(good).status).toBe(0);

    write(
      "scripts/custom-lint-exceptions.json",
      JSON.stringify([
        {
          path: bad,
          line: 1,
          column: 5,
          issue: 4313,
          reason: "",
          rule: "runtime-fixture-filename",
          fixture: "korean-sample.pdf",
        },
      ]),
    );
    const invalid = lint(bad);
    expect(invalid.status).toBe(1);
    expect(invalid.stderr).toContain(
      "requires an SDK path, positive line/column/issue, rule, reason and normalized fixture name",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

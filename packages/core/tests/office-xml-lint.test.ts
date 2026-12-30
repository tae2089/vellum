import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const cli = fileURLToPath(new URL("../../../scripts/custom-lint.mjs", import.meta.url));
const bad = "packages/core/src/adapters/office-chart/compatibility.ts";
const another = "packages/core/src/adapters/pptx/pptx-theme.ts";

it("reports Office XML tag and attribute regexes without enabling enforcement #4314", () => {
  const root = mkdtempSync(join(tmpdir(), "vellum-office-xml-lint-"));
  const write = (file: string, source: string) => {
    const destination = join(root, file);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, source);
  };
  const lint = (...args: string[]) =>
    spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8" });

  try {
    const tagPattern = String.raw`xml.match(/<c:legend\b[^>]*>/g);`;
    write(
      bad,
      [
        tagPattern,
        String.raw`attrs.match(/\bc:val\s*=\s*["']([^"']+)["']/);`,
        'const tag = "c:ser";',
        `const label = new RegExp(\`<\${tag}\\\\b[^>]*>\`);`,
        'const repeated = "<";',
        'const suffix = ">";',
        "const tagRegex = RegExp(repeated + tag + suffix + repeated + tag + suffix);",
        "const copy = /<c:legend\\b[^>]*>/g;",
        "new RegExp(dynamicPattern);",
        '{ const RegExp = somethingElse; RegExp("<w:tag>"); }',
        `// ${tagPattern}`,
        `const example = ${JSON.stringify(tagPattern)};`,
        String.raw`const format = /^\d+(?:\.\d+)?$/.exec(getXmlAttr(attrs, "size"));`,
        String.raw`const presence = /<p:notes(?=[\s/>])/.test(xml);`,
        "visitOfficeTags(xml, visit);",
        "const relational = /[<>=]+/.exec(value);",
      ].join("\n"),
    );
    write(another, tagPattern);
    write("packages/core/src/adapters/office-xml-balance.ts", tagPattern);
    write("packages/core/src/adapters/office-chart/a.test.ts", tagPattern);
    write("packages/core/src/adapters/pdf/example.ts", tagPattern);
    write("tests/fixtures/MANIFEST.json", '{"fixtures":[]}');
    execFileSync("git", ["init", "-q"], { cwd: root });
    execFileSync("git", ["add", "."], { cwd: root });

    const all = lint("--diagnose-office-xml");
    expect(all.status).toBe(0);
    expect(all.stderr).toBe("");
    expect(all.stdout).toContain("6 Office XML diagnostics");
    for (const [line, column, form] of [
      [1, 11, "opening-tag"],
      [2, 13, "attribute"],
      [4, 15, "opening-tag"],
      [7, 18, "opening-tag"],
      [8, 14, "opening-tag"],
    ]) {
      expect(all.stdout).toContain(`${bad}:${line}:${column}: office-xml-regexp ${form}`);
    }
    expect(all.stdout).toContain(`${another}:1:11: office-xml-regexp opening-tag`);
    expect(lint("--diagnose-office-xml", join(root, bad), another).stdout).toBe(all.stdout);
    expect(lint("--diagnose-office-xml", another, join(root, bad)).stdout).toBe(all.stdout);
    const normal = lint();
    expect(normal.status).toBe(0);
    expect(normal.stdout).toContain("0 findings");
    expect(normal.stdout).not.toContain("office-xml-regexp");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

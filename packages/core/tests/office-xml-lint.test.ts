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

it("diagnoses grouped attributes and allows local RegExp references used only for presence", () => {
  const root = mkdtempSync(join(tmpdir(), "vellum-office-xml-presence-"));
  try {
    const target = join(root, bad);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(
      target,
      [
        "export {};",
        String.raw`attrs.match(/\s+(?:val)="([^"]+)"/);`,
        String.raw`attrs.match(/\b(val)\s*=\s*['"]([^'"]+)['"]/);`,
        String.raw`attrs.match(/[\s]+(?:val)="([^"]+)"/);`,
        String.raw`attrs.match(/\\s+(?:val)="([^"]+)"/);`,
        String.raw`const presence = /<w:rels\b[^>]*>/;`,
        "presence.test(xml);",
        'presence["test"](otherXml);',
        'const flags = "i";',
        'const constructorPresence = new RegExp("<w:footnote>", flags);',
        "constructorPresence.test(xml);",
        String.raw`const mixed = /<w:item\b[^>]*>/;`,
        "mixed.test(xml);",
        "mixed.exec(xml);",
        String.raw`const escaped = /<w:field\b[^>]*>/;`,
        "escaped.test(xml);",
        "consume({ escaped });",
        'const dynamicFlags = RegExp("<w:native>", flagsFromElsewhere);',
        "dynamicFlags.test(xml);",
        String.raw`export const publicRegexp = /<w:exported\b[^>]*>/;`,
        "publicRegexp.test(xml);",
        String.raw`const publicAlias = /<w:publicAlias\b[^>]*>/;`,
        "publicAlias.test(xml);",
        "export { publicAlias as exportedAlias };",
        String.raw`const shadowed = /<w:shadow\b[^>]*>/;`,
        "shadowed.test(xml);",
        "{ const shadowed = unrelated; consume(shadowed); }",
        String.raw`const callable = /<w:read\b[^>]*>/;`,
        "callable.test;",
      ].join("\n"),
    );
    const result = spawnSync(process.execPath, [cli, "--diagnose-office-xml", bad], {
      cwd: root,
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const locations = result.stdout.split("\n").flatMap((line) => {
      const match = line.match(/:(\d+):\d+: office-xml-regexp (attribute|opening-tag) /);
      return match ? [[Number(match[1]), match[2]]] : [];
    });
    expect(locations).toEqual([
      [2, "attribute"],
      [3, "attribute"],
      [12, "opening-tag"],
      [15, "opening-tag"],
      [18, "opening-tag"],
      [20, "opening-tag"],
      [22, "opening-tag"],
      [28, "opening-tag"],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("reviews one exact Office XML occurrence and reports copies or stale locations", () => {
  const root = mkdtempSync(join(tmpdir(), "vellum-office-xml-review-"));
  const write = (file: string, source: string) => {
    const destination = join(root, file);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, source);
  };
  const lint = (...args: string[]) =>
    spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8" });
  const registry = "synthetic-reviewed.json";
  const scan = (...args: string[]) =>
    lint("--diagnose-office-xml", "--reviewed-exceptions", registry, ...args);
  const check = (...args: string[]) =>
    lint("--check-office-xml", "--reviewed-exceptions", registry, ...args);

  const expression = "RegExp(pattern, flags)";
  const occurrence = `xml.match(${expression});`;
  const source = (flags = "g") =>
    [
      'const pattern = "<c:legend[^>]*>";',
      `const flags = "${flags}";`,
      occurrence,
      "export {};",
    ].join("\n");
  const entry = {
    path: bad,
    line: 3,
    column: 11,
    issue: 4314,
    reason: "Synthetic compatibility case for AST tests",
    rule: "office-xml-regexp",
    form: "opening-tag",
    pattern: "<c:legend[^>]*>",
    flags: "g",
    expression,
  };
  const stale = `${bad}:3:11: office-xml-regexp stale exception for #4314`;
  const at = (file: string, line: number) => `${file}:${line}:11: office-xml-regexp opening-tag`;

  try {
    write(bad, source());
    write(another, "// An unrelated source.");
    write(registry, JSON.stringify([entry]));
    write("tests/fixtures/MANIFEST.json", '{"fixtures":[]}');
    execFileSync("git", ["init", "-q"], { cwd: root });
    execFileSync("git", ["add", "."], { cwd: root });

    expect(lint("--diagnose-office-xml", bad).stdout).toContain(at(bad, 3));
    expect(lint("--check-office-xml", bad).status).toBe(1);
    expect(scan(bad)).toMatchObject({
      status: 0,
      stdout: "[custom-lint] 0 Office XML diagnostics\n",
    });
    expect(check(bad)).toMatchObject({
      status: 0,
      stdout: "[custom-lint] 0 Office XML diagnostics\n",
    });

    write(bad, source().replace("export {};", `${occurrence}\nexport {};`));
    write(another, source());
    const copied = scan();
    expect(copied.status).toBe(0);
    expect(copied.stdout).toContain(at(bad, 4));
    expect(copied.stdout).toContain(at(another, 3));
    expect(copied.stdout).toContain("2 Office XML diagnostics");
    expect(scan(another, bad).stdout).toBe(copied.stdout);
    expect(check()).toMatchObject({ status: 1, stdout: copied.stdout });
    expect(lint().stdout).toContain("0 findings");

    write(bad, source("i"));
    const changedFlags = scan(bad);
    expect(changedFlags.status).toBe(0);
    expect(changedFlags.stdout).toContain(at(bad, 3));
    expect(changedFlags.stdout).toContain(stale);

    write(bad, source().replace("c:legend", "c:series"));
    const changedPattern = scan(bad);
    expect(changedPattern.stdout).toContain(at(bad, 3));
    expect(changedPattern.stdout).toContain(stale);

    write(bad, source().replace("pattern, flags)", "pattern, flags.toLowerCase())"));
    const dynamicFlags = scan(bad);
    expect(dynamicFlags.stdout).toContain(at(bad, 3));
    expect(dynamicFlags.stdout).toContain(stale);

    write(bad, `// Moved\n${source()}`);
    const moved = scan(bad);
    expect(moved.stdout).toContain(at(bad, 4));
    expect(moved.stdout).toContain(stale);

    write(bad, "// Removed");
    expect(scan(bad).stdout).toContain(stale);
    expect(scan(another).stdout).not.toContain(stale);
    expect(check(bad)).toMatchObject({
      status: 1,
      stdout: `${stale}\n[custom-lint] 1 Office XML diagnostics\n`,
    });

    rmSync(join(root, bad));
    execFileSync("git", ["add", "-u"], { cwd: root });
    expect(scan().stdout).toContain(stale);
    expect(scan(another).stdout).not.toContain(stale);
    expect(check()).toMatchObject({ status: 1, stdout: scan().stdout });

    write(registry, JSON.stringify([entry, entry]));
    const duplicate = scan(bad);
    expect(duplicate.status).toBe(1);
    expect(duplicate.stderr).toContain("Duplicate custom-lint exception");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("reviews the outer inline RegExp as one occurrence with its effective flags", () => {
  const root = mkdtempSync(join(tmpdir(), "vellum-office-xml-inline-regexp-"));
  const target = join(root, bad);
  const registry = join(root, "synthetic-reviewed.json");
  const check = (...args: string[]) =>
    spawnSync(process.execPath, [cli, "--check-office-xml", ...args, bad], {
      cwd: root,
      encoding: "utf8",
    });
  const sources = [
    { expression: 'new RegExp((/<w:tag[^>]*>/g), "i")', flags: "i" },
    { expression: "RegExp(/<w:tag[^>]*>/g, undefined)", flags: "g" },
    { expression: 'RegExp(new RegExp(/<w:tag[^>]*>/g, "i"))', flags: "i" },
    { expression: 'new RegExp(/<w:tag[^>]*>/g, "")', flags: "" },
  ];
  const findings = sources.map(({ expression, flags }, index) => ({
    path: bad,
    line: index + 4,
    column: 11,
    issue: 4314,
    reason: "Synthetic inline constructor case",
    rule: "office-xml-regexp",
    form: "opening-tag",
    pattern: "<w:tag[^>]*>",
    flags,
    expression,
  }));
  try {
    mkdirSync(dirname(target), { recursive: true });
    const source = [
      "export {};",
      '(new RegExp(/<w:tag[^>]*>/g, "i")).test(xml);',
      "const present = (RegExp(/<w:tag[^>]*>/i)); (present).test(xml);",
      ...sources.map(({ expression }) => `xml.match(${expression});`),
    ].join("\n");
    writeFileSync(target, source);
    const unreviewed = check();
    expect(unreviewed.status).toBe(1);
    expect(unreviewed.stdout).toBe(
      [
        ...findings.map(
          ({ line, column }) =>
            `${bad}:${line}:${column}: office-xml-regexp opening-tag "<w:tag[^>]*>"`,
        ),
        "[custom-lint] 4 Office XML diagnostics\n",
      ].join("\n"),
    );
    writeFileSync(registry, JSON.stringify(findings));
    expect(check("--reviewed-exceptions", registry)).toMatchObject({
      status: 0,
      stdout: "[custom-lint] 0 Office XML diagnostics\n",
    });
    writeFileSync(registry, JSON.stringify([{ ...findings[0], flags: "g" }, ...findings.slice(1)]));
    const wrongFlags = check("--reviewed-exceptions", registry);
    expect(wrongFlags.status).toBe(1);
    expect(wrongFlags.stdout).toContain(`${bad}:4:11: office-xml-regexp stale exception`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

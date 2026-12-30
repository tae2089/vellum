import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const cli = fileURLToPath(new URL("../../../scripts/custom-lint.mjs", import.meta.url));
const file = "packages/ui/src/components/example.ts";

it("reports direct UI coordinate thresholds while preserving measured comparisons #4315", () => {
  const root = mkdtempSync(join(tmpdir(), "vellum-ui-coordinate-lint-"));
  const write = (path: string, contents: string) => {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, contents);
  };
  const lint = (...args: string[]) =>
    spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8" });

  try {
    const example = [
      "function predicate(event, pane, edge, iconSize) {",
      "  if (event.clientX > 24) return;",
      "  if (-5 < event.clientY) return;",
      '  if (pane.getBoundingClientRect()["right"] <= 80) return;',
      "  const rect = pane.getBoundingClientRect();",
      "  const top = rect.top;",
      "  if (top === 12) return;",
      "  let cursor;",
      "  cursor = event.clientY;",
      "  if (cursor < 10) return;",
      "  if (event.clientX >= 0 || 0 > rect.bottom || event.clientY === -0) return;",
      "  if (event.clientX > rect.left || edge > event.clientX) return;",
      "  if (iconSize > 16 || rect.width > 20 || unrelated.right > 5) return;",
      "  if (event.clientY > MIN_PANE_Y) return;",
      "  let changed = event.clientX;",
      "  changed++;",
      "  if (changed < 15) return;",
      "  let multi = event.clientY;",
      "  multi = value;",
      "  if (multi < 15) return;",
      "  let fromArray = event.clientX;",
      "  [fromArray] = values;",
      "  if (fromArray < 15) return;",
      "  let fromObject = event.clientY;",
      "  ({ fromObject } = options);",
      "  if (fromObject < 15) return;",
      "  let fromNested = event.clientX;",
      "  ({ nested: [fromNested = fallback] } = options);",
      "  if (fromNested < 15) return;",
      "  let inLoop = event.clientY;",
      "  for (inLoop of values) {}",
      "  if (inLoop < 15) return;",
      "  return () => { if (top === 24) return; };",
      "}",
    ].join("\n");
    write(file, example);
    write("packages/core/src/example.ts", example);
    write("packages/ui/src/components/example.test.ts", example);
    write("tests/fixtures/MANIFEST.json", '{"fixtures":[]}');
    execFileSync("git", ["init", "-q"], { cwd: root });
    execFileSync("git", ["add", "."], { cwd: root });

    const all = lint("--diagnose-ui-coordinates");
    expect(all.status).toBe(0);
    expect(all.stderr).toBe("");
    expect(all.stdout).toContain("5 UI coordinate diagnostics");
    for (const [line, column, type] of [
      [2, 23, "pointer coordinate"],
      [3, 7, "pointer coordinate"],
      [4, 48, "DOMRect edge"],
      [7, 15, "DOMRect edge"],
      [10, 16, "pointer coordinate"],
    ]) {
      expect(all.stdout).toContain(`${file}:${line}:${column}: ui-fixed-coordinate ${type}`);
    }
    expect(lint("--diagnose-ui-coordinates", join(root, file)).stdout).toBe(all.stdout);
    expect(lint().stdout).toContain("0 findings");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

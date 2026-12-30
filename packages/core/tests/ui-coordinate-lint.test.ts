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
      "function predicate(event: PointerEvent, pane: Element, edge: number, iconSize: number) {",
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
    const typed = "packages/ui/src/components/typed.ts";
    write("packages/ui/src/components/event-type.ts", "export type EventSource = MouseEvent;");
    write("packages/ui/src/dom-events.d.ts", "declare const globalEvent: PointerEvent;");
    write("packages/ui/tsconfig.json", '{"include":["src"]}');
    write(
      typed,
      [
        'import type { EventSource } from "./event-type.js";',
        "interface BillingRecord { clientX: number; clientY: number }",
        "interface Lookalike { getBoundingClientRect(): DOMRect }",
        "function compare(record: BillingRecord, fake: Lookalike, event: EventSource, mixed: MouseEvent | BillingRecord, touch: Touch, range: Range, pane: HTMLElement) {",
        "  if (record.clientX < 24 || record.clientY < 24) return;",
        "  if (fake.getBoundingClientRect().top < 24) return;",
        "  if (mixed.clientX < 24) return;",
        "  if (event.clientX < 21) return;",
        "  if (touch.clientY < 22) return;",
        "  if (range.getBoundingClientRect().bottom < 23) return;",
        "  pane.addEventListener('pointermove', (e) => { if (e.clientX < 25) return; });",
        "  if (globalEvent.clientY < 26) return;",
        "}",
        "function ambiguousRect(source: Element | Lookalike) {",
        "  if (source.getBoundingClientRect().top < 24) return;",
        "}",
        "function destructure(event: PointerEvent, record: BillingRecord, mixed: MouseEvent | BillingRecord) {",
        "  const { clientX, clientY: vertical } = event;",
        "  if (clientX < 41) return;",
        "  if (vertical < 42) return;",
        "  const { clientX: account } = record;",
        "  if (account < 24) return;",
        "  const { clientX: unresolved } = mixed;",
        "  if (unresolved < 24) return;",
        "  let assigned: number;",
        "  ({ clientX: assigned } = event);",
        "  if (assigned < 43) return;",
        "  let modified: number;",
        "  ({ clientY: modified } = event);",
        "  modified = 1;",
        "  if (modified < 24) return;",
        "  let { clientY: rebound } = event;",
        "  rebound = account;",
        "  if (rebound < 24) return;",
        "  let { clientY: defaulted = account } = event;",
        "  if (defaulted < 24) return;",
        "  return () => clientX < 24;",
        "}",
      ].join("\n"),
    );
    write(file, example);
    write("packages/core/src/example.ts", example);
    write("packages/ui/src/components/example.test.ts", example);
    write("tests/fixtures/MANIFEST.json", '{"fixtures":[]}');
    execFileSync("git", ["init", "-q"], { cwd: root });
    execFileSync("git", ["add", "."], { cwd: root });

    const all = lint("--diagnose-ui-coordinates");
    expect(all.status).toBe(0);
    expect(all.stderr).toBe("");
    expect(all.stdout).toContain("13 UI coordinate diagnostics");
    const typedOnly = lint("--diagnose-ui-coordinates", typed);
    expect(typedOnly.status).toBe(0);
    expect(typedOnly.stdout).toContain("8 UI coordinate diagnostics");
    expect(typedOnly.stdout).not.toContain("compared with 24");
    for (const [line, kind] of [
      [8, "pointer coordinate"],
      [9, "pointer coordinate"],
      [10, "DOMRect edge"],
      [11, "pointer coordinate"],
      [12, "pointer coordinate"],
      [19, "pointer coordinate"],
      [20, "pointer coordinate"],
      [27, "pointer coordinate"],
    ]) {
      const pattern = new RegExp(`${typed}:${line}:[0-9]+: ui-fixed-coordinate ${kind}`);
      expect(typedOnly.stdout).toMatch(pattern);
    }
    for (const [line, column, type] of [
      [2, 23, "pointer coordinate"],
      [3, 7, "pointer coordinate"],
      [4, 48, "DOMRect edge"],
      [7, 15, "DOMRect edge"],
      [10, 16, "pointer coordinate"],
    ]) {
      expect(all.stdout).toContain(`${file}:${line}:${column}: ui-fixed-coordinate ${type}`);
    }
    expect(lint("--diagnose-ui-coordinates", join(root, file), join(root, typed)).stdout).toBe(
      all.stdout,
    );
    expect(lint("--check-ui-coordinates")).toMatchObject({
      status: 1,
      stdout: all.stdout,
    });
    expect(
      lint("--check-ui-coordinates", "packages/ui/src/components/event-type.ts"),
    ).toMatchObject({
      status: 0,
      stdout: "[custom-lint] 0 UI coordinate diagnostics\n",
    });
    expect(lint().stdout).toContain("0 findings");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

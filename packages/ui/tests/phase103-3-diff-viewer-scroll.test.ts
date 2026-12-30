import { diffPageTexts } from "@vellum-sdk/core";
import { describe, expect, it } from "vitest";
import {
  alignSideBySideLines,
  renderDiffContent,
  VellumDiffViewerElement,
} from "../src/components/vellum-diff-viewer.js";

function renderToString(tpl: unknown): string {
  if (!tpl || typeof tpl !== "object" || !("strings" in tpl) || !("values" in tpl)) return "";
  const { strings, values } = tpl as { strings: readonly string[]; values: unknown[] };
  let out = "";
  for (let i = 0; i < strings.length; i++) {
    out += strings[i] ?? "";
    const val = values[i];
    if (Array.isArray(val)) out += val.map(renderToString).join("");
    else if (val && typeof val === "object" && "strings" in val) out += renderToString(val);
    else if (val !== undefined && val !== null && typeof val !== "symbol") out += String(val);
  }
  return out;
}

describe("Phase 103-3 vellum-diff-viewer fixed-height side-by-side scrolling (#1368)", () => {
  it("uses a single shared vertical scroll container with sticky column headers", () => {
    const cssText = VellumDiffViewerElement.styles.toString();
    expect(cssText).toMatch(/\.side-by-side\s*\{[^}]*flex:\s*1;/);
    expect(cssText).toMatch(/\.side-by-side\s*\{[^}]*min-height:\s*0;/);
    expect(cssText).toMatch(/\.side-by-side\s*\{[^}]*overflow-y:\s*auto;/);
    expect(cssText).toMatch(/\.diff-col\s*\{[^}]*min-width:\s*0;/);
    expect(cssText).toMatch(/\.diff-col header\s*\{[^}]*position:\s*sticky;/);
    expect(cssText).toMatch(/\.diff-col header\s*\{[^}]*top:\s*0;/);
    expect(cssText).toMatch(/\.overlay-diff\s*\{[^}]*flex:\s*1;/);
    expect(cssText).toMatch(/\.overlay-diff\s*\{[^}]*min-height:\s*0;/);
    expect(cssText).toMatch(/\.overlay-diff\s*\{[^}]*overflow:\s*auto;/);
    // `.col-body` must not create an independent scroll container (CSS promotes overflow-x: auto -> overflow-y: auto)
    expect(cssText).not.toMatch(/\.col-body\s*\{[^}]*overflow/);
  });

  it("aligns equal lines and pads unequal delete/insert hunks with spacer rows", () => {
    const diff = diffPageTexts(
      "line 1\nold A\nold B\nold C\nline 5",
      "line 1\nnew X\nline 5\nextra tail",
    );
    const aligned = alignSideBySideLines(diff.ops);
    expect(aligned.left.length).toBe(aligned.right.length);

    const line1IdxL = aligned.left.findIndex((op) => op?.value === "line 1");
    const line1IdxR = aligned.right.findIndex((op) => op?.value === "line 1");
    const line5IdxL = aligned.left.findIndex((op) => op?.value === "line 5");
    const line5IdxR = aligned.right.findIndex((op) => op?.value === "line 5");
    expect(line1IdxL).toBe(line1IdxR);
    expect(line5IdxL).toBe(line5IdxR);

    // 3 deletes vs 1 insert produces 2 spacer slots on the right
    expect(aligned.right.slice(1, 4)).toEqual([{ kind: "insert", value: "new X" }, null, null]);
    // trailing insert produces 1 spacer slot on the left
    expect(aligned.left[aligned.left.length - 1]).toBeNull();
    expect(aligned.right[aligned.right.length - 1]).toEqual({
      kind: "insert",
      value: "extra tail",
    });
  });

  it("renders a balanced 120-line side-by-side diff with final line in both columns", () => {
    const beforeLines = Array.from(
      { length: 120 },
      (_, i) => `Line ${String(i + 1).padStart(3, "0")}: original`,
    );
    const afterLines = beforeLines.map((line, i) =>
      i % 15 === 0 ? `Line ${String(i + 1).padStart(3, "0")}: revised` : line,
    );
    afterLines.splice(40, 0, "Inserted extra A", "Inserted extra B");
    const diff = diffPageTexts(beforeLines.join("\n"), afterLines.join("\n"));

    const html = renderToString(renderDiffContent("side-by-side", diff, "Before", "After"));
    const [beforeCol = "", afterCol = ""] = html.split('data-side="after"');
    const leftCount = (beforeCol.match(/class="line /g) ?? []).length;
    const rightCount = (afterCol.match(/class="line /g) ?? []).length;

    expect(leftCount).toBe(rightCount);
    expect(leftCount).toBeGreaterThanOrEqual(122);
    expect(beforeCol).toContain("op-spacer");
    expect(beforeCol).toContain("Line 120: original");
    expect(afterCol).toContain("Line 120: original");
  });

  it("keeps single-line word flow intact without spacer lines (#544)", () => {
    const singleLine = diffPageTexts("alpha beta gamma", "alpha delta gamma");
    const html = renderToString(renderDiffContent("side-by-side", singleLine, "V1", "V2"));
    expect(html).toContain('class="word-flow"');
    expect(html).not.toContain("op-spacer");
    expect(html).not.toContain('class="line ');
  });
});

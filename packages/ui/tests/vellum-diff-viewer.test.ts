import { diffPageTexts, diffRgbaBuffers } from "@vellum/core";
import { describe, expect, it } from "vitest";
import { formatDiffSummary, renderDiffContent } from "../src/components/vellum-diff-viewer.js";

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

describe("vellum-diff-viewer", () => {
  const textDiff = diffPageTexts("Alpha\nBeta", "Alpha\nGamma");
  const visualDiff = diffRgbaBuffers(
    new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255]),
    new Uint8ClampedArray([255, 0, 0, 255, 255, 255, 255, 255]),
    2,
    1,
  );

  it("formats combined semantic and visual diff summary", () => {
    expect(formatDiffSummary(textDiff, visualDiff)).toBe("+1 / -1 · 50.0% px changed");
    expect(formatDiffSummary(null, null)).toBe("No diff loaded");
  });

  it("renders side-by-side and overlay views", () => {
    const sideHtml = renderToString(renderDiffContent("side-by-side", textDiff, "V1", "V2"));
    expect(sideHtml).toContain('data-mode="side-by-side"');
    expect(sideHtml).toContain("Beta");
    expect(sideHtml).toContain("Gamma");

    const overlayHtml = renderToString(renderDiffContent("overlay", textDiff, "V1", "V2"));
    expect(overlayHtml).toContain('data-mode="overlay"');
    expect(overlayHtml).toContain("op-delete");
    expect(overlayHtml).toContain("op-insert");
  });
});

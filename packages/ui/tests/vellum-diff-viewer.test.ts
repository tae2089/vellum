import { diffPageTexts, diffRgbaBuffers } from "@vellum-sdk/core";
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
    expect(overlayHtml).toContain("data-diff-unit=line");
    expect(overlayHtml).toContain("op-delete");
    expect(overlayHtml).toContain("op-insert");
  });

  it("preserves single-line word flow in side-by-side and line breaks in overlay (#544)", () => {
    const singleLine = diffPageTexts("서울 부산 대구", "서울 인천 대구");
    const sideSingle = renderToString(renderDiffContent("side-by-side", singleLine, "V1", "V2"));
    expect(sideSingle).toContain("data-diff-unit=word");
    expect(sideSingle).toContain('class="word-flow"');
    expect(sideSingle).not.toContain('class="line ');

    const multiLine = diffPageTexts("서울\n\n부산\n대구", "서울\n\n인천\n대구");
    const overlayMulti = renderToString(renderDiffContent("overlay", multiLine, "V1", "V2"));
    expect(overlayMulti).toContain("data-diff-unit=line");
    expect(overlayMulti).toContain('class="line op-equal"');
    expect(overlayMulti).toContain("\u00A0"); // preserves blank line
  });
});

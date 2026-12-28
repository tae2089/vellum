import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import type { DocxParagraph } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

const edge = { style: "single" as const, color: "#000000", sizePt: 1, spacePt: 20 };
const borders = { top: edge, bottom: edge };
function tops(bordered: number[]) {
  const doc = parsedDocx(["a", "b", "c", "d"]);
  for (const i of bordered) (doc.blocks[i] as DocxParagraph).borders = borders;
  const lines = layoutDocxDocument(doc).pages[0]?.lines ?? [];
  return lines.map((line) => Math.round((line.y - (lines[0]?.y ?? 0)) * 100) / 100);
}

describe("#2855 space between paragraph text and its borders", () => {
  it("adds it above and below the text in the flow", () => {
    const [, b, c, d] = tops([]);
    expect(tops([1])).toEqual(
      [0, (b ?? 0) + 20, (c ?? 0) + 40, (d ?? 0) + 40].map((y) => Math.round(y * 100) / 100),
    );
  });

  it("adds it once around paragraphs that share the borders", () => {
    const [, b, c, d] = tops([]);
    expect(tops([1, 2])).toEqual(
      [0, (b ?? 0) + 20, (c ?? 0) + 20, (d ?? 0) + 40].map((y) => Math.round(y * 100) / 100),
    );
  });
});

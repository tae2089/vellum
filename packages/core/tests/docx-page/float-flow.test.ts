import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { DEFAULT_PAGE_SETUP } from "../../src/adapters/docx/docx-types.js";
import { floatingImage, parsedDocx } from "./parsed-docx.js";

const text = Array.from({ length: 700 }, (_, i) => `w${i}`).join(" ");
const content = DEFAULT_PAGE_SETUP.widthPt - 108;

export const lay = (wrapText?: "bothSides" | "left" | "right" | "largest", offset?: number) => {
  const doc = parsedDocx([text]);
  doc.blocks.unshift(floatingImage({ wrapText, offset }));
  return layoutDocxDocument(doc).pages[0]?.lines ?? [];
};
const end = (line: ReturnType<typeof lay>[number]) =>
  line.x + Math.max(...line.runs.map((run) => run.x + run.width));

describe("#2934 lines below a floating picture", () => {
  it("returns to the full width once the picture has ended", () => {
    const lines = lay();
    const below = lines.filter((line) => line.y > 54 + 70).slice(0, -1);
    expect(below.length).toBeGreaterThan(3);
    for (const line of below) expect(end(line) - line.x).toBeGreaterThan(content * 0.9);
    const beside = lines.filter((line) => line.y < 54 + 60);
    for (const line of beside) expect(end(line) - line.x).toBeLessThan(content * 0.6);
    expect(
      lines
        .map((l) => l.runs.map((r) => r.text).join(""))
        .join(" ")
        .split(/\s+/),
    ).toEqual(text.split(" "));
  });
});

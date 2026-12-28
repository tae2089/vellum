import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parsedDocx } from "./parsed-docx.js";

function framed(count: number) {
  const doc = parsedDocx(Array.from({ length: count }, (_, i) => `line${i}`));
  for (const block of doc.blocks)
    if (block.kind === "paragraph")
      block.frame = {
        width: 200,
        height: 0,
        x: 0,
        y: 200,
        horizontal: "page",
        vertical: "page",
        horizontalSpace: 0,
        verticalSpace: 0,
        wrap: true,
      };
  return layoutDocxDocument(doc).pages;
}

describe("#3467 frame longer than a page", () => {
  it("goes on to the next page, all lines inside the paper", () => {
    const pages = framed(120);
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages)
      for (const line of page.lines) expect(line.y + line.height).toBeLessThanOrEqual(page.height);
    expect(pages.flatMap((page) => page.lines)).toHaveLength(120);
  });

  // A short frame, the common case, is not split.
  it("keeps a short frame on one page at its place", () => {
    const [page, ...rest] = framed(3);
    expect(rest).toHaveLength(0);
    expect(page?.lines[0]?.y).toBe(200);
    expect(page?.paraBoxes).toHaveLength(1);
  });
});

describe("#3549 one frame paragraph longer than a page", () => {
  it("is cut between lines and goes on", () => {
    const doc = parsedDocx(["word ".repeat(3000)]);
    const [block] = doc.blocks;
    if (block?.kind !== "paragraph") throw new Error("no paragraph");
    block.frame = {
      width: 200,
      height: 0,
      x: 0,
      y: 200,
      horizontal: "page",
      vertical: "page",
      horizontalSpace: 0,
      verticalSpace: 0,
      wrap: true,
    };
    const pages = layoutDocxDocument(doc).pages;
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages)
      for (const line of page.lines) {
        expect(line.y).toBeGreaterThanOrEqual(0);
        expect(line.y + line.height).toBeLessThanOrEqual(page.height);
      }
    const text = pages.flatMap((page) => page.spans.map((span) => span.text)).join("");
    expect(text.match(/word/g)).toHaveLength(3000);
    // Search boxes move with the lines.
    for (const page of pages)
      for (const { rect } of page.spans) expect(rect.top + rect.height).toBeLessThanOrEqual(1.01);
  });
});

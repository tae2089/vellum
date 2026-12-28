import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { floatingImage, parsedDocx } from "./parsed-docx.js";

const words = (count: number) => Array.from({ length: count }, (_, i) => `word${i}`).join(" ");

function boxed(count: number) {
  const doc = parsedDocx([words(count)]);
  const paragraph = doc.blocks[0];
  if (paragraph?.kind === "paragraph") paragraph.shading = "#dbeafe";
  doc.blocks.unshift(floatingImage({ offset: 0 }) as never);
  const page = layoutDocxDocument(doc).pages[0];
  const right = Math.max(
    ...(page?.lines.flatMap((l) => l.runs.map((r) => l.x + r.x + r.width)) ?? []),
  );
  const box = page?.paraBoxes?.[0];
  return { right, boxRight: (box?.x ?? 0) + (box?.width ?? 0), image: page?.images[0] };
}

describe("#3412 shaded paragraph that starts beside a picture", () => {
  it("covers the text that runs on below the picture", () => {
    const { right, boxRight } = boxed(200);
    expect(boxRight).toBeGreaterThanOrEqual(right - 0.5);
  });

  // A paragraph without a float keeps the box it had.
  it("keeps the box of an ordinary paragraph at the column width", () => {
    const doc = parsedDocx([words(20)]);
    const paragraph = doc.blocks[0];
    if (paragraph?.kind === "paragraph") paragraph.shading = "#dbeafe";
    const box = layoutDocxDocument(doc).pages[0]?.paraBoxes?.[0];
    const setup = doc.pageSetup;
    expect(box?.width).toBeCloseTo(setup.widthPt - setup.marginLeft - setup.marginRight);
  });
});

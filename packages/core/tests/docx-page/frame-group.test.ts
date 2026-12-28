import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import type { DocxParagraph } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

const frame = {
  x: 250,
  y: 5,
  width: 150,
  height: 60,
  horizontal: "margin" as const,
  vertical: "text" as const,
  horizontalSpace: 6,
  verticalSpace: 4,
  wrap: true,
};
function lay(second: object = frame) {
  const doc = parsedDocx(["one", "two", "body"]);
  (doc.blocks[0] as DocxParagraph).frame = { ...frame };
  (doc.blocks[1] as DocxParagraph).frame = { ...second } as typeof frame;
  return layoutDocxDocument(doc).pages[0];
}

describe("#2928 consecutive paragraphs with one frame setting", () => {
  it("stacks them in a single frame", () => {
    const page = lay();
    const [one, two] = page?.lines ?? [];
    expect([two?.x, two?.y]).toEqual([one?.x, (one?.y ?? 0) + (one?.height ?? 0)]);
    expect(page?.paraBoxes).toHaveLength(1);
    expect(page?.frameRects).toHaveLength(1);
  });

  it("keeps frames with other settings apart", () => {
    const page = lay({ ...frame, x: 20 });
    expect(page?.paraBoxes).toHaveLength(2);
  });
});

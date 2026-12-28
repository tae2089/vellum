import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { floatingImage, parsedDocx } from "./parsed-docx.js";

function lay(before: number, wrap: "square" | "none") {
  const doc = parsedDocx(Array.from({ length: before + 1 }, (_, i) => `line number ${i}`));
  const image = floatingImage({ offset: 0 });
  if (image.kind === "image" && image.anchor) {
    image.anchor.vertical = { relative: "page", offset: 72 };
    image.anchor.wrap = wrap;
  }
  doc.blocks.splice(before, 0, image);
  return layoutDocxDocument(doc).pages[0];
}

describe("#2931 a wrapped picture placed above its paragraph", () => {
  it("does not cover text that is already there", () => {
    const page = lay(6, "square");
    const [image] = page?.images ?? [];
    for (const line of page?.lines ?? []) {
      const clear =
        line.y + line.height <= (image?.y ?? 0) ||
        line.y >= (image?.y ?? 0) + (image?.height ?? 0) ||
        line.x + (line.runs[0]?.x ?? 0) >= (image?.x ?? 0) + (image?.width ?? 0);
      expect(clear).toBe(true);
    }
  });

  it("keeps its stated position when nothing is in the way or text may lie under it", () => {
    expect(lay(0, "square")?.images[0]?.y).toBe(72);
    expect(lay(6, "none")?.images[0]?.y).toBe(72);
  });
});

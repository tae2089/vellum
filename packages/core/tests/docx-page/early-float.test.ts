import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { floatingImage, parsedDocx } from "./parsed-docx.js";

/** Eight paragraphs, then one that anchors a picture at `offset` from the page top. */
function laid(offset: number, count = 8) {
  const doc = parsedDocx(Array.from({ length: count }, (_, i) => `text ${i} `.repeat(14)));
  const image = floatingImage({ offset: 0 }) as { anchor: Record<string, unknown> };
  image.anchor.vertical = { relative: "page", offset };
  doc.blocks.splice(count - 1, 0, image as never);
  const [page] = layoutDocxDocument(doc).pages;
  const picture = page?.images[0];
  if (!page || !picture) throw new Error("no picture");
  const covered = page.lines.filter(
    (line) =>
      line.y < picture.y + picture.height &&
      line.y + line.height > picture.y &&
      line.runs.some((run) => line.x + run.x < picture.x + picture.width - 1),
  );
  return { page, picture, covered };
}

describe("#3466 picture asked above its paragraph", () => {
  it("stands where it was asked, the earlier text wrapped round it", () => {
    const { picture, covered, page } = laid(72);
    expect(picture.y).toBe(72);
    expect(covered).toEqual([]);
    expect(page.lines.map((l) => l.runs.map((r) => r.text).join("")).join("")).toContain("text 0");
  });

  // Below the earlier text nothing is laid out twice.
  it("keeps a picture asked below the text where it was", () => {
    expect(laid(500).picture.y).toBe(500);
  });
});

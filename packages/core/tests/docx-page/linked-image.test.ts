import { describe, expect, it } from "vitest";
import { extractImageFromRun } from "../../src/adapters/docx/docx-notes.js";

const run = (blip: string) =>
  `<w:drawing><wp:inline><wp:extent cx="1270000" cy="635000"/><wp:docPr descr="chart"/><a:blip ${blip}/></wp:inline></w:drawing>`;
const rels = new Map([
  ["web", { id: "web", target: "https://example.com/private/a.png", type: "image" }],
]);

describe("#2830 pictures without embedded data", () => {
  it("keeps the size of linked and broken pictures without using the address", () => {
    const linked = extractImageFromRun(run('r:link="web"'), rels);
    const broken = extractImageFromRun(run('r:embed="gone"'), rels);
    for (const image of [linked, broken])
      expect(image).toMatchObject({ widthPt: 100, heightPt: 50, alt: "chart" });
    expect(linked?.mediaPath).toBe("linked-image");
    expect(broken?.mediaPath).toBe("missing-image");
  });

  it("ignores a blip that names no picture", () => {
    expect(extractImageFromRun(run(""), rels)).toBeNull();
  });
});

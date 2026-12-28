import { describe, expect, it } from "vitest";
import { boxFragments } from "../../src/adapters/docx/docx-page/paragraph-decor.js";
import { parsedDocx } from "./parsed-docx.js";

function boxes(extra: object) {
  const block = { ...parsedDocx(["text"]).blocks[0], ...extra };
  const page = { lines: [], paraBoxes: [] as unknown[] };
  const part = { page: page as never, left: 0, width: 100, top: 0, bottom: 20 };
  boxFragments(block as never, [part], part);
  return page.paraBoxes;
}

describe("#3368 a paragraph with a pattern and no fill", () => {
  it("gets a box, and a plain paragraph still none", () => {
    expect(boxes({ shadingPattern: { pattern: "pct25", color: "#000000" } })).toHaveLength(1);
    expect(boxes({})).toHaveLength(0);
  });
});

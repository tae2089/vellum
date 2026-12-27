import { expect, it } from "vitest";
import { distributeLine } from "../src/adapters/docx/docx-distribute.js";
import { wrapRuns } from "../src/adapters/docx/docx-wrap.js";
import { parseRunStyle } from "../src/adapters/docx/docx-xml.js";

it("maintains a combining sequence and accounts for the gap between runs", () => {
  const style = parseRunStyle("");
  const runs = distributeLine(
    [
      { text: "e\u0301", x: 0, width: 5, style },
      { text: "BC", x: 5, width: 9, style },
    ],
    20,
  );
  expect(runs.map((r) => [r.x, r.width])).toEqual([
    [0, 5],
    [15, 19],
  ]);
  expect(runs.map((r) => r.text).join("")).toBe("e\u0301BC");
});

it("uses the width in twips for fitting without affecting adjacent text", () => {
  const style = parseRunStyle('<w:fitText w:val="3000"/>');
  const lines = wrapRuns(
    [
      { text: "wide", style },
      { text: "short", style: parseRunStyle("") },
    ],
    500,
  );
  expect(lines[0].runs[0].width).toBeCloseTo(150);
  expect(lines[0].runs[1].x).toBeCloseTo(150);
});

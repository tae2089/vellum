import { expect, it } from "vitest";
import {
  createDocxNumberingState,
  parseNumbering,
  resolveDocxListMarker,
} from "../src/adapters/docx/docx-numbering.js";

function markers(restart: number) {
  const levels = parseNumbering(`<w:numbering><w:abstractNum w:abstractNumId="42">
 <w:lvl w:ilvl="0"><w:numFmt w:val="upperRoman"/><w:lvlText w:val="%1"/><w:suff w:val="nothing"/></w:lvl>
 <w:lvl w:ilvl="1"><w:lvlText w:val="%1.%2"/><w:lvlRestart w:val="0"/></w:lvl>
 <w:lvl w:ilvl="2"><w:lvlText w:val="%1.%2.%3"/><w:isLgl/><w:lvlRestart w:val="${restart}"/></w:lvl>
 </w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="42"/></w:num></w:numbering>`);
  const state = createDocxNumberingState();
  return [0, 1, 2, 1, 2, 0, 1, 2].map((i) =>
    resolveDocxListMarker(
      `<w:numPr><w:ilvl w:val="${i}"/><w:numId w:val="1"/></w:numPr>`,
      undefined,
      levels,
      state,
    ),
  );
}
it("keeps non-restarting counters and applies legal numbering to each reference", () => {
  expect(markers(0)).toEqual(["I", "I.1", "1.1.1", "I.2", "1.2.2", "II", "II.3", "2.3.3"]);
});
it("uses one-based restart levels and ignores invalid deeper levels", () => {
  expect(markers(1).at(4)).toBe("1.2.2");
  expect(markers(1).at(-1)).toBe("2.3.1");
  expect(markers(2).at(4)).toBe("1.2.1");
  expect(markers(4).at(4)).toBe("1.2.1");
});

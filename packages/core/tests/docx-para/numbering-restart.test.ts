import { expect, test } from "vitest";
import {
  createDocxNumberingState,
  parseNumbering,
  resolveDocxListMarker,
} from "../../src/adapters/docx/docx-numbering.js";

function resolve(xml: string, items: number[][]) {
  const numbering = parseNumbering(`<w:numbering>${xml}</w:numbering>`);
  const state = createDocxNumberingState();
  return items.map(([id, level]) =>
    resolveDocxListMarker(
      `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${id}"/></w:numPr>`,
      undefined,
      numbering,
      state,
    ),
  );
}

test.each(["bullet", "none"])("#2836 a %s parent restarts numeric child levels", (format) => {
  const xml = `<w:abstractNum w:abstractNumId="1">
    <w:lvl w:ilvl="0"><w:numFmt w:val="${format}"/><w:lvlText w:val="•"/></w:lvl>
    <w:lvl w:ilvl="1"><w:lvlText w:val="%2."/></w:lvl>
    <w:lvl w:ilvl="2"><w:lvlText w:val="%3)"/><w:lvlRestart w:val="0"/></w:lvl>
    </w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>`;
  const parent = format === "bullet" ? "•" : undefined;
  const items = [0, 1, 1, 2, 0, 1, 1, 2].map((level) => [1, level]);
  expect(resolve(xml, items)).toEqual([parent, "1.", "2.", "1)", parent, "1.", "2.", "2)"]);
});

test("#2833 an overridden parent starts and resets its numeric children", () => {
  const xml = `<w:abstractNum w:abstractNumId="1">
    <w:lvl w:ilvl="0"><w:lvlText w:val="%1."/></w:lvl>
    <w:lvl w:ilvl="1"><w:lvlText w:val="%1.%2"/></w:lvl>
    <w:lvl w:ilvl="2"><w:lvlText w:val="%3)"/><w:lvlRestart w:val="0"/></w:lvl>
    </w:abstractNum>
    <w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>
    <w:num w:numId="2"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0">
      <w:startOverride w:val="4"/>
    </w:lvlOverride></w:num>`;
  const items = [1, 2].flatMap((id) => [0, 1, 1, 2, 0, 1, 2].map((level) => [id, level]));
  expect(resolve(xml, items)).toEqual([
    "1.",
    "1.1",
    "1.2",
    "1)",
    "2.",
    "2.1",
    "2)",
    "4.",
    "4.1",
    "4.2",
    "3)",
    "5.",
    "5.1",
    "4)",
  ]);
});

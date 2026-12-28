import { describe, expect, it } from "vitest";
import { parseRunStyle } from "../../src/adapters/docx/docx-table/run-style.js";
import { splitScriptFonts } from "../../src/adapters/docx/docx-table/script-fonts.js";

const pieces = (fonts: string, text: string) =>
  splitScriptFonts([{ text, style: parseRunStyle(`<w:rFonts ${fonts}/>`) }]).map((run) => [
    run.text,
    run.style.fontFamily,
  ]);
const both = 'w:ascii="Courier New" w:hAnsi="Arial"';

describe("DOCX hAnsi font (#3450)", () => {
  it("takes the characters beyond ASCII", () => {
    expect(pieces(both, "abc é ñ xyz")).toEqual([
      ["abc ", "Courier New"],
      ["é ñ ", "Arial"],
      ["xyz", "Courier New"],
    ]);
  });

  it("changes nothing where one font is named, or for East Asian text", () => {
    expect(pieces('w:ascii="Arial" w:hAnsi="Arial"', "abc é")).toEqual([["abc é", "Arial"]]);
    expect(pieces('w:ascii="Arial"', "abc é")).toEqual([["abc é", "Arial"]]);
    expect(pieces(`${both} w:eastAsia="Batang"`, "a 한 é")).toEqual([
      ["a ", "Courier New"],
      ["한 ", "Batang"],
      ["é", "Arial"],
    ]);
  });
});

describe("DOCX hAnsi font and combining marks (#3450)", () => {
  it("keeps an accented letter whole, composed or not", () => {
    expect(pieces('w:ascii="Courier New" w:hAnsi="Arial"', "é\u00e9e\u0301e")).toEqual([
      ["é\u00e9e\u0301", "Arial"],
      ["e", "Courier New"],
    ]);
  });
});

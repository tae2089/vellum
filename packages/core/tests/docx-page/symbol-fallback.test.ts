import { describe, expect, it } from "vitest";
import { parseSingleRunBody } from "../../src/adapters/docx/docx-run-parser.js";
import type { DocxRun, DocxRunStyle } from "../../src/adapters/docx/docx-types.js";

function sym(font: string, codes: string[]) {
  const runs: DocxRun[] = [];
  parseSingleRunBody(
    codes.map((code) => `<w:sym w:font="${font}" w:char="${code}"/>`).join(""),
    { fontFamily: "serif" } as DocxRunStyle,
    undefined,
    () => runs,
    [],
    [],
  );
  return runs.map((r) => r.text).join("");
}

describe("#2508 common bullets and codes outside the tables", () => {
  it("shows the Wingdings bullet", () => {
    expect(sym("Wingdings", ["F0B7", "F0A7", "F076", "F0D8"])).toBe("•▪❖➢");
  });

  it("keeps the earlier stand-ins for other fonts", () => {
    // The font itself has a clapper board at B7 and a disc at 6E (#3468, #3550).
    expect(sym("Webdings", ["F0B7", "F06E"])).toBe("🎬●");
    expect(sym("Wingdings 2", ["F0A8"])).toBe("☐");
    expect(sym("Wingdings", ["F0E1"])).toBe("↑");
  });
});

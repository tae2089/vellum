import { describe, expect, it } from "vitest";
import {
  displayFieldText,
  type OverstrikeStyle,
  overstrikeStyle,
} from "../../src/adapters/docx/docx-page/display-field.js";
import { DEFAULT_RUN_STYLE } from "../../src/adapters/docx/docx-types.js";

const style = (instr: string) => overstrikeStyle(instr, DEFAULT_RUN_STYLE) as OverstrikeStyle;

describe("#3421 EQ \\o overstrike", () => {
  it("stacks the characters in the width of the widest", () => {
    const stacked = style(" EQ \\o\\ac(○,인) ");
    expect(stacked.overstrike).toEqual(["○", "인"]);
    expect(stacked.fitWidthPt).toBeLessThanOrEqual(DEFAULT_RUN_STYLE.fontSize * 1.2);
    // Both stay in the text of the page.
    expect(displayFieldText(" EQ \\o(○,인) ")).toBe("○인");
  });

  it("leaves other fields as they were", () => {
    for (const instr of [" EQ \\f(1,2) ", " EQ \\o(A) ", " MACROBUTTON x y "])
      expect(style(instr).overstrike).toBeUndefined();
  });
});

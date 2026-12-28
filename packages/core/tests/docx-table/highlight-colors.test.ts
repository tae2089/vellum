import { describe, expect, it } from "vitest";
import { parseExtraRunProps } from "../../src/adapters/docx/docx-style-props.js";

describe("DOCX highlight colours (#2815)", () => {
  it.each([
    ["yellow", "#ffff00"],
    ["green", "#00ff00"],
    ["cyan", "#00ffff"],
    ["magenta", "#ff00ff"],
    ["blue", "#0000ff"],
    ["red", "#ff0000"],
    ["darkBlue", "#000080"],
    ["darkCyan", "#008080"],
    ["darkGreen", "#008000"],
    ["darkMagenta", "#800080"],
    ["darkRed", "#800000"],
    ["darkYellow", "#808000"],
    ["darkGray", "#808080"],
    ["lightGray", "#c0c0c0"],
    ["black", "#000000"],
    ["white", "#ffffff"],
  ])("paints %s as Word does", (name, color) => {
    expect(parseExtraRunProps(`<w:highlight w:val="${name}"/>`).highlight).toBe(color);
  });
});

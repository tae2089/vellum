import { describe, expect, it } from "vitest";
import { symbolFallback, symbolText } from "../../src/adapters/docx/docx-page/symbol-fonts.js";

describe("#3468 Webdings and Wingdings 2 and 3", () => {
  it("shows the characters of the issue", () => {
    const codes: Array<[string, number, string]> = [
      ["Webdings", 0xf034, "▶"],
      ["Webdings", 0xf063, "□"],
      ["Wingdings 2", 0xf050, "✓"],
      ["Wingdings 2", 0xf052, "☑"],
      ["Wingdings 3", 0xf075, "▶"],
      ["Wingdings 3", 0xf0d2, "→"],
    ];
    for (const [font, code, shown] of codes) expect(symbolFallback(font, code)).toBe(shown);
    expect(symbolText("Wingdings 2", "jk")).toBe("①②");
  });

  // The tables already in use stay as they were, and text fonts are left alone.
  it("keeps Wingdings, Symbol and ordinary fonts", () => {
    expect(symbolFallback("Wingdings", 0xf0fc)).toBe("✓");
    expect(symbolFallback("Symbol", 0xf061)).toBe("α");
    expect(symbolText("Arial", "abc")).toBeUndefined();
  });
});

describe("#3550 more picture-font characters", () => {
  it("shows the spider and others that stayed boxes", () => {
    expect(symbolFallback("Webdings", 0xf021)).toBe("🕷");
    expect(symbolFallback("Webdings", 0xf0fc)).toBe("🌍");
    expect(symbolFallback("Wingdings", 0xf043)).toBe("👍");
    expect(symbolFallback("Wingdings", 0xf081)).toBe("①");
  });

  it("keeps the characters chosen before", () => {
    expect(symbolFallback("Wingdings", 0xf0d8)).toBe("➢");
    expect(symbolFallback("Wingdings", 0xf06c)).toBe("●");
    expect(symbolFallback("Webdings", 0xf063)).toBe("□");
  });
});

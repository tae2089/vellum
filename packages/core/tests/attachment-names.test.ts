import { describe, expect, it } from "vitest";
import { sanitizeDisplayName, splitFileNameExtension } from "../src/display-name-policy.js";

describe("attachment name limits (#1372)", () => {
  it.each([".pdf", ".csv", ".DOCX", ".7z", ".x_t", ".x_b", ".ko-KR", ".한글", ".c++"])(
    "reserves space for %s",
    (suffix) => {
      const baseName = `${"가".repeat(119 - suffix.length)}…`;
      const parts = splitFileNameExtension(`${"가".repeat(121)}${suffix}`);
      expect(parts).toEqual({
        baseName,
        extension: suffix.toLowerCase(),
        fullName: baseName + suffix,
      });
      expect(parts.fullName).toHaveLength(120);
      expect(splitFileNameExtension(parts.fullName)).toEqual(parts);
    },
  );

  it("keeps a name at the limit and separates only its final extension", () => {
    const baseName = `${"x".repeat(113)}.tar`;
    expect(splitFileNameExtension(`${baseName}.gz`)).toEqual({
      baseName,
      extension: ".gz",
      fullName: `${baseName}.gz`,
    });
  });

  it("removes controls and collapses spaces before budgeting the suffix", () => {
    expect(splitFileNameExtension("  한글   \u202E내용.\u2066P\u0000D\u0085F\u2069 ")).toEqual({
      baseName: "한글 내용",
      extension: ".pdf",
      fullName: "한글 내용.PDF",
    });
    expect(splitFileNameExtension("\u202e\u0007")).toEqual({
      baseName: "document",
      extension: "",
      fullName: "document",
    });
  });

  it("never leaves half a surrogate pair before the ellipsis", () => {
    const partial = splitFileNameExtension(`${"a".repeat(114)}📄extra.pdf`);
    const whole = splitFileNameExtension(`${"a".repeat(113)}📄extra.pdf`);
    expect(partial.fullName).toBe(`${"a".repeat(114)}….pdf`);
    expect(whole.fullName).toBe(`${"a".repeat(113)}📄….pdf`);
    expect(sanitizeDisplayName("123456📄long", 8)).toBe("123456…");
  });

  it.each(["e\u0301", "🇰🇷", "👨‍👩‍👧‍👦"])(
    "#4191 keeps complete %s graphemes within the ellipsis and extension budget",
    (cluster) => {
      const raw = `123456${cluster}xa`;
      const limit = "123456".length + cluster.length;
      expect(sanitizeDisplayName(raw, limit)).toBe("123456…");
      expect(sanitizeDisplayName(raw, limit + 1)).toBe(`123456${cluster}…`);

      const extension = ".DOCX";
      const prefix = "a".repeat(120 - extension.length - cluster.length);
      const display = `${prefix}…`;
      expect(splitFileNameExtension(`\u202e${prefix}${cluster}xa.\u0000DOCX`)).toEqual({
        baseName: display,
        extension: ".docx",
        fullName: display + extension,
      });
    },
  );

  it.each([".hidden", "name.", "no extension", "file.two words", `file.${"x".repeat(130)}`])(
    "keeps a generic shortened label for %s",
    (name) => {
      const fullName = sanitizeDisplayName(name);
      expect(splitFileNameExtension(name)).toEqual({ baseName: fullName, extension: "", fullName });
      expect(fullName.length).toBeLessThanOrEqual(120);
    },
  );

  it("preserves the ellipsis fallback for a NaN display limit", () => {
    expect(sanitizeDisplayName("report", Number.NaN)).toBe("…");
  });
});

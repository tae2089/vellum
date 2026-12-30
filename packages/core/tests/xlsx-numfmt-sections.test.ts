import { describe, expect, it } from "vitest";
import { formatXlsxNumberWithColor, formatXlsxText } from "../src/adapters/xlsx/xlsx-format.js";

const custom = (code: string) => new Map([[164, code]]);
const number = (value: number, code: string) =>
  formatXlsxNumberWithColor(String(value), 164, custom(code));

describe("XLSX number format section boundaries", () => {
  it("preserves an escaped semicolon and applies the negative section", () => {
    const code = String.raw`0\;" kg";[Red](0)`;
    expect(number(2, code).text).toBe("2; kg");
    expect(number(-2, code)).toEqual({ text: "(2)", color: "#ff0000" });
  });

  it.each([
    [String.raw`0\\;(0)`, "2\\"],
    [String.raw`0\";(0)`, '2"'],
    ['0";";(0)', "2;"],
    ["0_;;(0)", "2"],
  ])("consumes literal tokens before splitting %s", (code, expected) => {
    expect(number(2, code).text).toBe(expected);
    expect(number(-2, code).text).toBe("(2)");
  });

  it("keeps a semicolon fill in the positive section", () => {
    const code = "0*;;(0)";
    expect(number(2, code)).toEqual({ text: "2", fill: { at: 1, ch: ";" } });
    expect(number(-2, code).text).toBe("(2)");
  });

  it("keeps zero and text sections in their original positions", () => {
    const code = String.raw`0\;;(0);"none";"Name: "@`;
    expect(number(0, code).text).toBe("none");
    expect(formatXlsxText("Ada", 164, custom(code)).text).toBe("Name: Ada");
    const normal = '0;(0);"none";"Name: "@';
    expect(number(-2, normal).text).toBe("(2)");
    expect(number(0, normal).text).toBe("none");
    expect(formatXlsxText("Ada", 164, custom(normal)).text).toBe("Name: Ada");
  });
});

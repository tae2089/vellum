import { expect, it } from "vitest";
import { formatXlsxNumber } from "../src/adapters/xlsx/xlsx-format.js";

it.each([
  ["123456", "123.5E+3"],
  ["0.01234", "12.3E-3"],
  ["0", "0.0E+0"],
  ["999.99", "1.0E+3"],
  ["-0.0000001", "-100.0E-9"],
  ["5e-324", "4.9E-324"],
])("groups engineering powers for %s", (input, expected) => {
  const custom = new Map([[164, "##0.0E+0"]]);
  for (const id of [48, 164]) expect(formatXlsxNumber(input, id, custom)).toBe(expected);
});
it("formats General and signed scientific powers independently", () => {
  const custom = new Map([[164, "0.00E-000"]]);
  expect(formatXlsxNumber("-1e-7", 0, custom)).toBe("-1E-07");
  expect(formatXlsxNumber("1e+21", undefined, custom)).toBe("1E+21");
  expect(formatXlsxNumber("123", 164, custom)).toBe("1.23E002");
  expect(formatXlsxNumber("0.01", 164, custom)).toBe("1.00E-002");
});

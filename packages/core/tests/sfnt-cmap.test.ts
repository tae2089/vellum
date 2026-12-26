import { expect, it } from "vitest";
import { parseCmapTable } from "../src/fonts/sfnt-cmap.js";

it("reads a format 12 subtable within the requested range without losing the initial glyph offset", () => {
  const data = new DataView(new ArrayBuffer(70), 2);
  const table = { offset: 4, length: 64 };
  data.setUint16(6, 1);
  data.setUint16(8, 3);
  data.setUint16(10, 10);
  data.setUint32(12, 12);
  data.setUint16(16, 12);
  data.setUint32(20, 52);
  data.setUint32(28, 3);
  for (const [i, code] of [0x41, 0xabff, 0x20000].entries()) {
    data.setUint32(32 + i * 12, code);
    data.setUint32(36 + i * 12, code + 2);
    data.setUint32(40 + i * 12, 1 + i * 3);
  }
  expect(parseCmapTable(data, table).get(0x20002)).toBe(9);
  expect(Array.from(parseCmapTable(data, table, { min: 0xac00, max: 0xd7a3 }))).toEqual([
    [0xac00, 5],
    [0xac01, 6],
  ]);
  expect(parseCmapTable(data, { ...table, length: 63 }).size).toBe(0);
});

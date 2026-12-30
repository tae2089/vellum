import { beforeAll, describe, expect, it } from "vitest";
import { parseXlsxStyles } from "../../src/adapters/xlsx/xlsx-format.js";
import { parseXlsxCellBlock } from "../../src/adapters/xlsx/xlsx-rich-text.js";
import type { OoxmlWasmExports } from "../../src/worker/office-wasm-bridge.js";
import { parseXlsxWorkbookFromWasm } from "../../src/worker/xlsx-wasm-hydrate.js";
import { buildIsoDateCellWorkbook } from "./corpus.js";
import { loadRealVellumCoreWasm } from "./load-wasm.js";

const styles =
  '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="yyyy-mm-dd hh:mm:ss.000"/></numFmts><cellXfs><xf numFmtId="164"/></cellXfs></styleSheet>';
const invalid = [
  "2023-02-29",
  "1900-02-29",
  "2100-02-29",
  "2024-04-31",
  "2024-01-00",
  "2024-13-01",
  "2024-01-01T25:61:00",
  "2024-01-01T24:00:00",
  "2024-01-01T23:60:00",
  "2024-01-01T23:59:60",
];
const valid = [
  { text: "2023-03-01", display: "2023-03-01 00:00:00.000", serial1900: 44986 },
  {
    text: "2024-02-29T23:59:59.5Z",
    display: "2024-02-29 23:59:59.500",
    serial1900: 45351 + 86_399_500 / 86_400_000,
  },
  {
    text: "2000-02-29T12:30",
    display: "2000-02-29 12:30:00.000",
    serial1900: 36585 + 12.5 / 24,
  },
];

describe("#4163 typed worksheet dates", () => {
  let wasm: OoxmlWasmExports;
  beforeAll(async () => {
    wasm = await loadRealVellumCoreWasm();
  });

  it.each([false, true])(
    "validates date and time fields for both readers (1904=%s)",
    (date1904) => {
      const cases = [
        ...invalid.map((text) => ({ text, display: text, serial1900: undefined })),
        ...valid,
      ];
      const workbook = parseXlsxWorkbookFromWasm(
        buildIsoDateCellWorkbook(
          date1904,
          styles,
          cases.map(({ text }) => text),
        ),
        "typed-dates.xlsx",
        undefined,
        wasm,
      );
      const parsedStyles = parseXlsxStyles(styles);
      for (const [index, { text, display, serial1900 }] of cases.entries()) {
        const ts = parseXlsxCellBlock(
          't="d"',
          `<v>${text}</v>`,
          index,
          0,
          [],
          parsedStyles,
          date1904,
          new Map(),
        );
        const rust = workbook.sheets[0]?.cells.get(`${index}:0`);
        expect.soft(ts.value, `TS display: ${text}`).toBe(display);
        expect.soft(rust?.value, `Rust display: ${text}`).toBe(display);
        if (serial1900 === undefined) {
          expect.soft(ts.rawNumericValue, `TS serial: ${text}`).toBeUndefined();
          expect.soft(rust?.rawNumericValue, `Rust serial: ${text}`).toBeUndefined();
        } else {
          const serial = serial1900 - (date1904 ? 1462 : 0);
          expect.soft(ts.rawNumericValue, `TS serial: ${text}`).toBeCloseTo(serial, 8);
          expect.soft(rust?.rawNumericValue, `Rust serial: ${text}`).toBeCloseTo(serial, 8);
        }
      }
    },
  );
});

import { describe, expect, it } from "vitest";
import { parseXlsxArchive } from "../src/adapters/xlsx/xlsx-parser.js";
import type { XlsxCell } from "../src/adapters/xlsx/xlsx-types.js";
import { buildXlsxWithTables } from "./helpers/xlsx-package.js";

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';

/** Five rows by three columns of text, starting at A1. */
function grid(style = ""): string {
  const rows = [1, 2, 3, 4, 5].map(
    (r) =>
      `<row r="${r}">${["A", "B", "C"]
        .map((c) => `<c r="${c}${r}" t="inlineStr"${style}><is><t>${c}${r}</t></is></c>`)
        .join("")}</row>`,
  );
  return `<sheetData>${rows.join("")}</sheetData>`;
}

function table(styleInfo: string, attrs = ""): string {
  return `<table ${NS} id="1" name="T" displayName="T" ref="A1:C5"${attrs}>${styleInfo}</table>`;
}

async function openTable(
  styleInfo: string,
  opts: { attrs?: string; stylesXml?: string; sheetData?: string } = {},
): Promise<(ref: string) => XlsxCell | undefined> {
  const bytes = buildXlsxWithTables({
    sheetData: opts.sheetData ?? grid(),
    ...(opts.stylesXml ? { stylesXml: opts.stylesXml } : {}),
    tables: [table(styleInfo, opts.attrs)],
  });
  const cells = (await parseXlsxArchive(bytes, "t.xlsx")).sheets[0]?.cells;
  return (ref) => [...(cells?.values() ?? [])].find((c) => c.ref === ref);
}

function customStyles(dxfs: string, elements: string, extra = ""): string {
  return `<styleSheet ${NS}><fonts><font/></fonts><fills><fill/></fills><borders><border/></borders><cellXfs><xf/></cellXfs><dxfs>${dxfs}</dxfs><tableStyles${extra}><tableStyle name="내스타일" pivot="0">${elements}</tableStyle></tableStyles></styleSheet>`;
}

const PURPLE_HEADER = `<dxf><font><b/><color rgb="FFFFFFFF"/></font><fill><patternFill><bgColor rgb="FF7030A0"/></patternFill></fill></dxf>`;
const YELLOW = `<dxf><fill><patternFill><bgColor rgb="FFFFFF00"/></patternFill></fill></dxf>`;
const GREEN = `<dxf><fill><patternFill><bgColor rgb="FF00FF00"/></patternFill></fill></dxf>`;

describe("XLSX table styles", () => {
  it.each(["", '<tableStyleInfo showRowStripes="1"/>'])(
    "#2793: a table without a style name keeps only the cells' own formatting (%s)",
    async (info) => {
      const cell = await openTable(info);
      for (const ref of ["A1", "A2", "B3"]) {
        expect(cell(ref)?.fill).toBeUndefined();
        expect(cell(ref)?.color).toBeUndefined();
        expect(cell(ref)?.bold).toBeUndefined();
        expect(cell(ref)?.borders).toBeUndefined();
      }
    },
  );

  it("#2791: a workbook-defined table style is drawn from its dxf elements", async () => {
    const cell = await openTable('<tableStyleInfo name="내스타일" showRowStripes="1"/>', {
      stylesXml: customStyles(
        PURPLE_HEADER + YELLOW,
        '<tableStyleElement type="headerRow" dxfId="0"/><tableStyleElement type="firstRowStripe" dxfId="1"/>',
      ),
    });
    expect(cell("A1")).toMatchObject({ fill: "#7030a0", color: "#ffffff", bold: true });
    expect(cell("A2")?.fill).toBe("#ffff00");
    expect(cell("A3")?.fill).toBeUndefined();
    expect(cell("A4")?.fill).toBe("#ffff00");
    expect(cell("A3")?.borders).toBeUndefined();
  });

  it("#2791: stripe sizes and element precedence follow the style definition", async () => {
    const cell = await openTable(
      '<tableStyleInfo name="내스타일" showRowStripes="1" showColumnStripes="1" showFirstColumn="1"/>',
      {
        attrs: ' totalsRowCount="1"',
        stylesXml: customStyles(
          PURPLE_HEADER + YELLOW + GREEN,
          '<tableStyleElement type="firstRowStripe" size="2" dxfId="1"/><tableStyleElement type="secondColumnStripe" dxfId="2"/><tableStyleElement type="firstColumn" dxfId="0"/><tableStyleElement type="totalRow" dxfId="2"/>',
        ),
      },
    );
    expect(["B2", "B3", "B4"].map((r) => cell(r)?.fill)).toEqual(["#ffff00", "#ffff00", "#00ff00"]);
    expect(cell("C4")?.fill).toBeUndefined();
    expect(cell("A4")?.fill).toBe("#7030a0");
    expect(cell("A5")?.fill).toBe("#00ff00");
  });

  it("#2791: outer and inner borders of a custom style land on the matching cell edges", async () => {
    const side = (n: string, s: string) => `<${n} style="${s}"><color rgb="FF112233"/></${n}>`;
    const cell = await openTable('<tableStyleInfo name="내스타일"/>', {
      stylesXml: customStyles(
        `<dxf><border>${side("left", "thick")}${side("top", "medium")}${side("vertical", "dotted")}${side("horizontal", "thin")}</border></dxf>`,
        '<tableStyleElement type="wholeTable" dxfId="0"/>',
      ),
    });
    expect(cell("A1")?.borders?.top?.style).toBe("medium");
    expect(cell("A1")?.borders?.left?.style).toBe("thick");
    expect(cell("B2")?.borders?.left?.style).toBe("dotted");
    expect(cell("B2")?.borders?.top?.style).toBe("thin");
    expect(cell("C5")?.borders?.bottom).toBeUndefined();
    expect(cell("C5")?.borders?.right).toBeUndefined();
  });

  it("#2794: column stripes alternate from the first column and the last column is emphasised", async () => {
    const stripes = await openTable(
      '<tableStyleInfo name="TableStyleMedium3" showColumnStripes="1" showRowStripes="0"/>',
    );
    for (const row of [2, 3]) {
      expect(stripes(`A${row}`)?.fill).toBe("#fbe5d6");
      expect(stripes(`B${row}`)?.fill).toBeUndefined();
      expect(stripes(`C${row}`)?.fill).toBe("#fbe5d6");
    }
    const last = await openTable('<tableStyleInfo name="TableStyleMedium3" showLastColumn="1"/>');
    expect(last("C3")?.bold).toBe(true);
    expect(last("B3")?.bold).toBeUndefined();
  });

  it("#2796: light styles take their header look from the style number", async () => {
    const light1 = await openTable('<tableStyleInfo name="TableStyleLight1"/>');
    expect(light1("A1")).toMatchObject({ bold: true, color: "#000000" });
    expect(light1("A1")?.fill).toBeUndefined();
    expect(light1("A1")?.borders?.bottom).toEqual({ style: "thin", color: "#000000" });
    expect(light1("A3")?.borders).toBeUndefined();

    const light9 = await openTable('<tableStyleInfo name="TableStyleLight9"/>');
    expect(light9("A1")).toMatchObject({ fill: "#4472c4", color: "#ffffff", bold: true });
    expect(light9("A3")?.fill).toBeUndefined();

    const light15 = await openTable('<tableStyleInfo name="TableStyleLight15"/>');
    expect(light15("A1")?.fill).toBeUndefined();
    expect(light15("A1")?.borders?.bottom?.style).toBe("medium");
    expect(light15("B3")?.borders?.left?.style).toBe("thin");
  });

  it("#2796: dark styles paint every body row", async () => {
    const dark2 = await openTable('<tableStyleInfo name="TableStyleDark2"/>');
    expect(dark2("A1")).toMatchObject({ fill: "#000000", color: "#ffffff" });
    expect(["A2", "A3"].map((r) => dark2(r)?.fill)).toEqual(["#4472c4", "#4472c4"]);
    expect(dark2("A2")?.color).toBe("#ffffff");

    const dark9 = await openTable('<tableStyleInfo name="TableStyleDark9"/>');
    expect(dark9("A1")?.fill).toBe("#ed7d31");
    expect(["A2", "A3"].map((r) => dark9(r)?.fill)).toEqual(["#dae3f3", "#dae3f3"]);
  });

  it("#2796: the workbook's default font colour does not mask the table's text colour", async () => {
    const stylesXml = `<styleSheet ${NS}><fonts><font><color theme="1"/></font><font><color rgb="FFFF0000"/></font></fonts><fills><fill/></fills><borders><border/></borders><cellXfs><xf fontId="0"/><xf fontId="1"/></cellXfs></styleSheet>`;
    const info = '<tableStyleInfo name="TableStyleDark2"/>';
    expect((await openTable(info, { stylesXml }))("A1")?.color).toBe("#ffffff");
    const red = await openTable(info, { stylesXml, sheetData: grid(' s="1"') });
    expect(red("A1")?.color).toBe("#ff0000");
  });
});

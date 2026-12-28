import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { listZipEntries, readZipEntryBytes } from "../../src/adapters/office-zip.js";
import { fixtureWorkbookBytes } from "../xlsx-workbook-fixture.js";

export function pivotBodyWorkbook(styleName = "PivotStyleMedium9") {
  const rows = [
    ["Region", "Q1", "Q2", "Total"],
    ["North A", 4, 5, 9],
    ["North B", 3, 5, 8],
    ["North subtotal", 7, 10, 17],
    ["South", 9, 1, 10],
    ["Grand Total", 16, 11, 27],
  ];
  return fixtureWorkbookBytes([{ name: "Pivot bands", rows }], "", [
    {
      name: "xl/worksheets/_rels/sheet1.xml.rels",
      data: '<Relationships><Relationship Id="p" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotTable" Target="../pivotTables/pivotTable1.xml"/></Relationships>',
    },
    {
      name: "xl/pivotTables/pivotTable1.xml",
      data: `<pivotTableDefinition rowGrandTotals="1" colGrandTotals="1"><location ref="A1:D6" firstDataRow="1" firstDataCol="1"/><rowItems><i/><i/><i t="default"/><i/><i t="grand"/></rowItems><colItems><i/><i/><i t="grand"/></colItems><pivotTableStyleInfo ${styleName ? `name="${styleName}"` : ""} showRowStripes="1" showColStripes="0"/></pivotTableDefinition>`,
    },
  ]);
}

export async function customPivotWorkbook() {
  const bytes = pivotBodyWorkbook("");
  const custom =
    '<styleSheet><fonts><font/></fonts><fills><fill/></fills><borders><border/></borders><cellXfs><xf/></cellXfs><dxfs><dxf><fill><patternFill patternType="solid"><fgColor rgb="FFA7DC92"/></patternFill></fill></dxf><dxf><font><b/></font><fill><patternFill patternType="solid"><fgColor rgb="FF8D4DB1"/></patternFill></fill></dxf></dxfs><tableStyles defaultPivotStyle="CustomerPivot"><tableStyle name="CustomerPivot" pivot="1" table="0"><tableStyleElement type="firstRowStripe" dxfId="0" size="2"/><tableStyleElement type="firstSubtotalRow" dxfId="1"/></tableStyle></tableStyles></styleSheet>';
  const entries = await Promise.all(
    listZipEntries(bytes).map(async (entry) => ({
      name: entry.name,
      data:
        entry.name === "xl/styles.xml"
          ? new TextEncoder().encode(custom)
          : await readZipEntryBytes(bytes, entry),
    })),
  );
  return buildStoredZip(entries);
}

export function pivotStyleWorkbook(colGrandTotals = true) {
  return fixtureWorkbookBytes(
    [
      {
        name: "Pivot report",
        rows: [
          ["Region", "Sum"],
          ["North", 7],
          ["South", 12],
          ["Grand Total", 19],
        ],
      },
    ],
    "",
    [
      {
        name: "xl/worksheets/_rels/sheet1.xml.rels",
        data: '<Relationships><Relationship Id="pivot" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotTable" Target="../pivotTables/pivotTable1.xml"/></Relationships>',
      },
      {
        name: "xl/pivotTables/pivotTable1.xml",
        data: `<pivotTableDefinition name="RegionSales" colGrandTotals="${colGrandTotals ? 1 : 0}"><location ref="A1:B4" firstHeaderRow="0" firstDataRow="1" firstDataCol="1"/><pivotTableStyleInfo name="PivotStyleMedium9" showRowHeaders="1" showColHeaders="1"/></pivotTableDefinition>`,
      },
    ],
  );
}

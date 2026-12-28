import { fixtureWorkbookBytes } from "../xlsx-workbook-fixture.js";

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

import { expect, test } from "@playwright/test";
import { captureSheet, openStyledSheet } from "./xlsx-style-fixture";

test("conditional XLSX borders, decorations and formats match static cells only when the rule matches #2397", async ({
  page: p,
}, info) => {
  const font = '<font><i/><u/><strike/><sz val="19"/></font>';
  const border = '<border><bottom style="thick"><color rgb="FFFF0000"/></bottom></border>';
  const numFmt = '<numFmt numFmtId="167" formatCode="0.00%"/>';
  const styles = `<numFmts>${numFmt}</numFmts><fonts><font/>${font}</fonts><borders><border/>${border}</borders>
  <cellXfs><xf/><xf fontId="1" borderId="1" numFmtId="167"/></cellXfs>
  <dxfs><dxf>${font}${numFmt}${border}</dxf></dxfs>`;
  const sheet = (
    style: number,
    rule: string,
  ) => `<cols><col min="1" max="1" width="26"/></cols><sheetData>
  <row r="1" ht="34"><c r="A1" s="${style}"><v>0.75</v></c></row>
  <row r="2" ht="34"><c r="A2"><v>0.25</v></c></row></sheetData>${rule}`;
  const rule =
    '<conditionalFormatting sqref="A1:A2"><cfRule type="cellIs" operator="greaterThan" priority="1" dxfId="0"><formula>0.5</formula></cfRule></conditionalFormatting>';
  const expected = await (await openStyledSheet(p, styles, sheet(1, ""))).screenshot();
  const plain = await (await openStyledSheet(p, styles, sheet(0, ""))).screenshot();
  expect(expected.equals(plain)).toBe(false);
  const result = await (await openStyledSheet(p, styles, sheet(0, rule))).screenshot();
  await captureSheet(p, info, 2397);
  expect(expected.equals(result)).toBe(true);
});

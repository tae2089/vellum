import { expect, type Page, test } from "@playwright/test";
import { captureSheet, openStyledSheet } from "../xlsx-style-fixture";

const STYLES =
  '<numFmts/><fonts><font><b/><sz val="16"/><color rgb="FFFF0000"/></font></fonts><fills><fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/></patternFill></fill></fills><cellXfs><xf numFmtId="4"><alignment horizontal="center" vertical="top" wrapText="1"/></xf></cellXfs>';

async function draw(p: Page, style: string) {
  const cells = (row: number) =>
    `<c r="A${row}"${style}><v>1234.5</v></c><c r="B${row}"${style} t="inlineStr"><is><t>a long text that has to wrap</t></is></c>`;
  const canvas = await openStyledSheet(
    p,
    STYLES,
    `<sheetData><row r="1">${cells(1)}</row><row r="2">${cells(2)}</row></sheetData>`,
  );
  return canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL());
}

test("#2896 cells without a style number look like cells with style 0", async ({
  page: p,
}, info) => {
  const actual = await draw(p, "");
  await captureSheet(p, info, 2896);
  expect(actual === (await draw(p, ' s="0"'))).toBe(true);
});

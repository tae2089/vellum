import { expect, it } from "vitest";
import { parseGraphicTable } from "../../src/adapters/pptx/pptx-helpers.js";

it("#2691 cascades inline table region format before direct cell format", () => {
  const noFill = "<a:tr><a:tc><a:tcPr><a:noFill/></a:tcPr></a:tc></a:tr>";
  const style = `<a:tableStyle styleId="{00000000-0000-0000-0000-000000002691}">
  <a:wholeTbl>
    <a:tcTxStyle><a:srgbClr val="780098"/></a:tcTxStyle>
    <a:tcStyle>
      <a:tcBdr><a:insideH><a:ln w="25400"><a:solidFill><a:srgbClr val="008700"/></a:solidFill></a:ln></a:insideH></a:tcBdr>
      <a:fill><a:solidFill><a:srgbClr val="FFF2CC"/></a:solidFill></a:fill>
    </a:tcStyle>
  </a:wholeTbl>
  <a:firstRow><a:tcTxStyle b="on"><a:srgbClr val="FFFFFF"/></a:tcTxStyle>
    <a:tcStyle><a:fill><a:solidFill><a:srgbClr val="C00000"/></a:solidFill></a:fill></a:tcStyle>
  </a:firstRow>
</a:tableStyle>`;
  const xml = `<a:tbl><a:tblPr firstRow="1">${style}</a:tblPr><a:tr><a:tc/></a:tr>${noFill}<a:tr><a:tc/></a:tr></a:tbl>`;
  const table = parseGraphicTable(xml, { x: 0, y: 0, width: 100, height: 120 });
  const cells = table?.cells?.map((row) => row[0]);
  expect(cells?.[0]).toMatchObject({
    fillColor: "#c00000",
    styleTextColor: "#ffffff",
    styleBold: true,
  });
  expect(cells?.[1]).toMatchObject({
    noFill: true,
    styleTextColor: "#780098",
    borders: { top: { color: "#008700", width: 2 } },
  });
  expect(cells?.[1]).not.toHaveProperty("fillColor");
  expect(cells?.[2]).toMatchObject({ fillColor: "#fff2cc", styleTextColor: "#780098" });
});

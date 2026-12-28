import { expect, it } from "vitest";
import { parseGraphicTable } from "../../src/adapters/pptx/pptx-helpers.js";
import { parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

const ph = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
const theme = parseThemeColors(
  `<a:theme><a:themeElements><a:fmtScheme><a:fillStyleLst>${ph}<a:noFill/></a:fillStyleLst><a:lnStyleLst><a:ln w="63500">${ph}<a:prstDash val="dash"/></a:ln></a:lnStyleLst></a:fmtScheme></a:themeElements></a:theme>`,
);
const fillRef = (index: number) =>
  `<a:fillRef idx="${index}"><a:srgbClr val="22AA44"/></a:fillRef>`;
const lineRef = '<a:lnRef idx="1"><a:srgbClr val="550066"/></a:lnRef>';
function styledCell(style: string, cell = "") {
  return parseGraphicTable(
    `<a:tbl><a:tblPr><a:tableStyle><a:wholeTbl><a:tcStyle>${style}</a:tcStyle></a:wholeTbl></a:tableStyle></a:tblPr><a:tr><a:tc><a:tcPr>${cell}</a:tcPr></a:tc></a:tr></a:tbl>`,
    { x: 0, y: 0, width: 140, height: 65 },
    theme,
  )?.cells?.[0]?.[0];
}

it("#3378 resolves referenced cell fill and outline including phClr and line parameters", () => {
  expect(styledCell(`<a:tcBdr><a:left>${lineRef}</a:left></a:tcBdr>${fillRef(1)}`)).toMatchObject({
    fillColor: "#22aa44",
    borders: { left: { color: "#550066", width: 5, dashStyle: "dash" } },
  });
  expect(styledCell(fillRef(2))?.noFill).toBe(true);
  expect(styledCell(fillRef(99))?.fillColor).toBeUndefined();
});

it("#3378 direct noFill and a solid border keep their precedence over references", () => {
  const style = `<a:tcBdr><a:left>${lineRef}</a:left></a:tcBdr>${fillRef(1)}`;
  const cell =
    '<a:noFill/><a:lnL w="25400"><a:solidFill><a:srgbClr val="EE0033"/></a:solidFill></a:lnL>';
  const result = styledCell(style, cell);
  expect(result).toMatchObject({ noFill: true, borders: { left: { color: "#ee0033", width: 2 } } });
  expect(result?.fillColor).toBeUndefined();
  expect(result?.borders?.left?.dashStyle).toBeUndefined();
});

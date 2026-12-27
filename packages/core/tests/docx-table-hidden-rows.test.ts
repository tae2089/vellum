import { expect, test } from "vitest";
import { layoutDocxTable } from "../src/adapters/docx/docx-table-layout.js";
import { parseDocxTable } from "../src/adapters/docx/docx-table-parser.js";

const row = (pr: string) => `<w:tr><w:trPr>${pr}</w:trPr><w:tc><w:p><w:del/></w:p></w:tc></w:tr>`;
const parse = (...props: string[]) =>
  parseDocxTable(`<w:tbl>${props.map(row).join("")}</w:tbl>`, () => []);
test("row markers omit hidden and deleted rows without dropping inline deletions or prior properties #2421", () => {
  const table = parse(
    "<w:hidden/>",
    "<w:del/>",
    '<w:hidden w:val="off"/><w:tblHeader/>',
    '<w:hidden w:val="0"/>',
    '<w:hidden w:val="false"/>',
    "<w:trPrChange><w:trPr><w:del/></w:trPr></w:trPrChange>",
  );
  expect(table.rows).toHaveLength(4);
  expect(table.headerRowCount).toBe(1);
});
test("entirely hidden table adds no spacing #2421", () => {
  let y = 10;
  layoutDocxTable(parse("<w:hidden/>"), {
    startX: 20,
    contentWidth: 400,
    marginTop: 10,
    bottomLimit: 500,
    getY: () => y,
    setY: (value) => {
      y = value;
    },
    newPage: () => {},
    pushCell: () => {},
    recordLines: () => {},
    layoutParagraph: () => ({ lines: [], totalHeight: 0 }),
  });
  expect(y).toBe(10);
});

import { expect, test } from "@playwright/test";
import { captureTable, cell, table } from "../docx-table-fixture";
import {
  definition,
  instance,
  item,
  level,
  openNumbering,
  readTextPaint,
  recordTextPaint,
} from "./paint-fixture";

test("DOCX paints empty list items in the body and table sequence cells #2840", async ({
  page,
}, info) => {
  const blank = (id: number) =>
    `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="${id}"/></w:numPr></w:pPr></w:p>`;
  const rows = ["First row", "Second row", "Third row"]
    .map((name) => `<w:tr><w:tc>${blank(2)}</w:tc>${cell(name)}</w:tr>`)
    .join("");
  const numbering =
    definition(1, level(0, "decimal", "%1.")) +
    instance(1) +
    definition(2, level(0, "decimal", "%1.", 8)) +
    instance(2);
  await recordTextPaint(page);
  await openNumbering(
    page,
    numbering,
    item(1, 0, "First item") + blank(1) + item(1, 0, "Third item") + table(rows, "", [600, 2100]),
  );
  const paint = await readTextPaint(page);
  const markers = paint
    .filter(({ text }) => /^\d+\.$/.test(text))
    .slice(0, 6)
    .sort((a, b) => a.y - b.y);
  expect(markers.map(({ text }) => text)).toEqual(["1.", "2.", "3.", "8.", "9.", "10."]);
  expect((markers[2]?.y ?? 0) - (markers[0]?.y ?? 0)).toBeGreaterThan(20);
  const firstRow = paint.find(({ text }) => text === "First row");
  expect(firstRow).toBeDefined();
  expect(Math.abs((markers[3]?.y ?? 0) - (firstRow?.y ?? 0))).toBeLessThan(3);
  await captureTable(page, info, 2840);
});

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

test("DOCX numbered list skips fully hidden and deleted items #2837", async ({ page }, info) => {
  const props = (mark: string) =>
    `<w:pPr><w:numPr><w:numId w:val="1"/></w:numPr><w:rPr>${mark}</w:rPr></w:pPr>`;
  const deleted = `<w:p>${props('<w:del w:id="1"/>')}<w:del w:id="2"><w:r><w:delText>Deleted item</w:delText></w:r></w:del></w:p>`;
  const hidden = `<w:p>${props("<w:vanish/>")}<w:r><w:rPr><w:vanish/></w:rPr><w:t>Hidden item</w:t></w:r></w:p>`;
  const body = [
    item(1, 0, "First visible"),
    deleted,
    item(1, 0, "Second visible"),
    hidden,
    item(1, 0, "Third visible"),
  ].join("");
  await recordTextPaint(page);
  await openNumbering(page, definition(1, level(0, "decimal", "%1.", 6)) + instance(1), body);
  const paint = await readTextPaint(page);
  const last = paint.findIndex(({ text }) => text === "Third visible");
  expect(last).toBeGreaterThan(0);
  const firstRender = paint.slice(0, last + 1).map(({ text }) => text);
  expect(firstRender.filter((text) => /^\d+\.$/.test(text))).toEqual(["6.", "7.", "8."]);
  expect(firstRender).not.toContain("Deleted item");
  expect(firstRender).not.toContain("Hidden item");
  await captureTable(page, info, 2837);
});

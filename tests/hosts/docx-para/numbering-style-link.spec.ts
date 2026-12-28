import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import {
  definition,
  instance,
  item,
  openNumbering,
  readTextPaint,
  recordTextPaint,
} from "./paint-fixture";

test("DOCX resolves number format and indent from numStyleLink #2556", async ({ page }, info) => {
  const numbering =
    definition(
      1,
      '<w:styleLink w:val="NL"/><w:lvl w:ilvl="0"><w:lvlText w:val="(%1)"/><w:pPr><w:ind w:left="900" w:hanging="360"/></w:pPr></w:lvl>',
    ) +
    definition(2, '<w:numStyleLink w:val="NL"/>') +
    instance(1) +
    instance(2);
  await recordTextPaint(page);
  await openNumbering(
    page,
    numbering,
    item(1, 0, "Source style") + item(2, 0, "Linked item A") + item(2, 0, "Linked item B"),
  );
  const paint = await readTextPaint(page);
  const markers = paint.filter(({ text }) => /^(\(\d+\)|\d+\.)$/.test(text)).slice(0, 3);
  expect(markers.map(({ text }) => text)).toEqual(["(1)", "(1)", "(2)"]);
  const positions = ["Source style", "Linked item A", "Linked item B"].map(
    (label) => paint.find(({ text }) => text === label)?.x ?? 0,
  );
  expect(Math.max(...positions) - Math.min(...positions)).toBeLessThan(2);
  expect(Math.min(...positions)).toBeGreaterThan(0);
  await captureTable(page, info, 2556);
});

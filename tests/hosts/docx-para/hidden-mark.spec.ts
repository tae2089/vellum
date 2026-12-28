import { expect, test } from "@playwright/test";
import { captureTable, openTable, paragraph } from "../docx-table-fixture";
import { readTextPaint, recordTextPaint } from "./paint-fixture";

test("DOCX joins text across a hidden paragraph mark but not an explicit visible one #2659", async ({
  page,
}, info) => {
  const row = (text: string, toggle: string) =>
    `<w:p><w:pPr><w:rPr><w:vanish ${toggle}/></w:rPr></w:pPr><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
  await recordTextPaint(page);
  await openTable(
    page,
    row("Joined ", "") + paragraph("text") + row("Separate", 'w:val="0"') + paragraph("line"),
  );
  const paint = await readTextPaint(page);
  const coords = (label: string) => {
    const point = paint.find(({ text }) => text.trim() === label);
    expect(point, label).toBeDefined();
    return point?.y ?? 0;
  };
  expect(coords("Joined")).toBe(coords("text"));
  expect(coords("line")).toBeGreaterThan(coords("Separate"));
  await captureTable(page, info, 2659);
});

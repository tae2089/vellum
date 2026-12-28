import { expect, test } from "@playwright/test";
import { captureTable, openTable, paragraph } from "../docx-table-fixture";
import { openDocxParts, readTextPaint, recordTextPaint } from "./paint-fixture";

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

test("DOCX joins a hidden paragraph mark inherited from a style without revealing hidden words #3373", async ({
  page,
}) => {
  const row = (label: string, props = "") =>
    `<w:p><w:pPr><w:pStyle w:val="Child"/>${props}</w:pPr><w:r><w:t>Hidden sample</w:t></w:r><w:r><w:rPr><w:vanish w:val="0"/></w:rPr><w:t xml:space="preserve">${label}</w:t></w:r></w:p>`;
  const styles =
    '<w:styles><w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:vanish/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>';
  await recordTextPaint(page);
  await openDocxParts(
    page,
    row("Left ") +
      paragraph("right") +
      row("Separate", '<w:rPr><w:vanish w:val="0"/></w:rPr>') +
      paragraph("line"),
    { "word/styles.xml": styles },
  );
  const paint = await readTextPaint(page);
  const y = (text: string) => {
    const point = paint.find((p) => p.text.trim() === text);
    expect(point, text).toBeDefined();
    return point?.y ?? 0;
  };
  expect(y("Left")).toBe(y("right"));
  expect(y("Separate")).toBeLessThan(y("line"));
  expect(paint.some(({ text }) => text.includes("Hidden sample"))).toBe(false);
});

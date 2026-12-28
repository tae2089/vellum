import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { openDocxParts, readTextPaint, recordTextPaint } from "./paint-fixture";

test("DOCX renders theme-only text colour and theme fonts #2474 #2754", async ({ page }, info) => {
  const theme =
    '<a:theme><a:themeElements><a:clrScheme><a:accent1><a:srgbClr val="C12749"/></a:accent1></a:clrScheme><a:fontScheme><a:majorFont><a:latin typeface="Courier New"/></a:majorFont><a:minorFont><a:latin typeface="Times New Roman"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>';
  const row = (label: string, pick: "major" | "minor") =>
    `<w:p><w:r><w:rPr><w:sz w:val="52"/><w:rFonts w:ascii="Arial" w:asciiTheme="${pick}HAnsi"/><w:color w:themeColor="accent1"/></w:rPr><w:t>${label}</w:t></w:r></w:p>`;
  await recordTextPaint(page);
  await openDocxParts(page, row("Major font", "major") + row("Minor font", "minor"), {
    "word/theme/theme1.xml": theme,
  });
  const paint = await readTextPaint(page);
  const major = paint.find(({ text }) => text === "Major font");
  const minor = paint.find(({ text }) => text === "Minor font");
  expect(major?.font).toContain("Courier New");
  expect(minor?.font).toContain("Times New Roman");
  expect(major?.color.toLowerCase()).toBe("#c12749");
  expect(minor?.color.toLowerCase()).toBe("#c12749");
  await captureTable(page, info, 2474);
  await captureTable(page, info, 2754);
});

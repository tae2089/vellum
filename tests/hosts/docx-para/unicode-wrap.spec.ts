import { expect, test } from "@playwright/test";
import { graphemes } from "../../../packages/core/src/graphemes.js";
import { captureTable, openTable } from "../docx-table-fixture";
import { readTextPaint, recordTextPaint } from "./paint-fixture";

const section =
  '<w:sectPr><w:pgSz w:w="4200" w:h="20000"/><w:pgMar w:left="720" w:right="720" w:top="720" w:bottom="720"/></w:sectPr>';
const row = (text: string) =>
  `<w:p><w:r><w:rPr><w:sz w:val="36"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;

test("DOCX wraps emoji, combining marks and decomposed Hangul whole #2888", async ({
  page,
}, info) => {
  const text = [
    "👨‍👩‍👧‍👦👩🏽‍💻🇰🇷❤️1️⃣".repeat(5),
    "한글".normalize("NFD").repeat(15),
    "e\u0301a\u0308n\u0303o\u0302".repeat(12),
  ];
  await recordTextPaint(page);
  await openTable(page, text.map(row).join("") + section);
  const source = text.join("");
  const displayed: string[] = [];
  let renderedLength = 0;
  for (const { text: line } of await readTextPaint(page)) {
    if (renderedLength >= source.length) break;
    renderedLength += line.length;
    displayed.push(line);
  }
  expect(displayed.length).toBeGreaterThan(text.length);
  expect(displayed.join("")).toBe(source);
  expect(displayed.flatMap((line) => [...graphemes(line)])).toEqual(
    text.flatMap((line) => [...graphemes(line)]),
  );
  await captureTable(page, info, 2888);
});

test("DOCX avoids opening and closing punctuation at invalid soft line edges #2887", async ({
  page,
}, info) => {
  const text = "글자입니다。」(괄호)「낫표」".repeat(8);
  await recordTextPaint(page);
  await openTable(page, row(text) + section);
  const lines: string[] = [];
  let length = 0;
  for (const { text: line } of await readTextPaint(page)) {
    if (length >= text.length) break;
    length += line.length;
    lines.push(line);
  }
  expect(lines.join("")).toBe(text);
  expect(lines.length).toBeGreaterThan(4);
  expect(lines.slice(1).filter((line) => /^[)。」]/.test(line))).toEqual([]);
  expect(lines.slice(0, -1).filter((line) => /[(「]$/.test(line))).toEqual([]);
  await captureTable(page, info, 2887);
});

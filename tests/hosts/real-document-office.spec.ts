import { expect, test } from "@playwright/test";
import type { TextSpan } from "../../packages/core/src/types.js";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { replaceDocument } from "../e2e/replace-document.js";
import { readVerifiedFixture } from "./real-documents/fixture-bytes.js";
import { officeRegressionCases } from "./real-documents/office-cases.js";

const docxRows = [
  ["항목", "상태"],
  ["안내문", "완료"],
  ["도서 목록", "확인 중"],
];
const xlsxRows = [
  ["한글 일정표"],
  ["날짜", "내용"],
  ["2024-02-29", "봄맞이 점검"],
  ["2024-03-01", "도서 정리"],
];
const mimeTypes = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

type PositionedText = Pick<TextSpan, "text" | "cell" | "tableCell" | "rect">;

function expectDocx(fullText: string, spans: readonly PositionedText[]): void {
  expect(fullText.includes("도서관 준비 기록"), "document title").toBe(true);
  expect(
    fullText.includes("바다숲 도서관은 목요일에 도서를 정리합니다."),
    "authored paragraph",
  ).toBe(true);
  for (const [row, columns] of docxRows.entries()) {
    for (const [column, expected] of columns.entries()) {
      const found = spans.find(
        ({ tableCell }) =>
          tableCell?.tableIndex === 0 && tableCell.row === row && tableCell.column === column,
      );
      expect(found?.text === expected, `table row ${row + 1}, column ${column + 1}`).toBe(true);
    }
  }
}

function expectXlsx(
  sheetNames: readonly string[] | undefined,
  spans: readonly PositionedText[],
): void {
  expect(sheetNames?.length === 1 && sheetNames[0] === "일정", "sheet names").toBe(true);
  const at = (row: number, column: number) =>
    spans.find(({ cell }) => cell?.sheetIndex === 0 && cell.row === row && cell.column === column);
  for (const [row, columns] of xlsxRows.entries()) {
    for (const [column, text] of columns.entries()) {
      expect(
        at(row, column)?.text === text,
        `cell ${String.fromCharCode(65 + column)}${row + 1}`,
      ).toBe(true);
    }
  }
  const title = at(0, 0)?.rect;
  const secondColumn = at(1, 1)?.rect;
  if (!title || !secondColumn) throw new Error("Missing merged title or column geometry");
  expect(title.left, "merged title reaches first column").toBeLessThan(secondColumn.left);
  expect(title.left + title.width, "merged title reaches end of B column").toBeCloseTo(
    secondColumn.left + secondColumn.width,
    6,
  );
}

for (const fixture of officeRegressionCases) {
  test(`real-document/${fixture.id}`, {
    annotation: { type: "real-document", description: fixture.id },
  }, async ({ page }) => {
    const buffer = await readVerifiedFixture(fixture);
    await page.goto("/");
    const viewer = page.locator("vellum-viewer");
    await replaceDocument(viewer, {
      name: fixture.file,
      mimeType: mimeTypes[fixture.format],
      buffer,
    });
    await expect(viewer.locator(".page-slot canvas").first(), "rendered page").toBeVisible();
    const query = fixture.format === "docx" ? "바다숲" : "봄맞이 점검";
    const actual = await viewer.evaluate(async (element: VellumViewerElement, query) => {
      const engine = element.getEngine();
      const document = engine.getState().document;
      const { fullText, spans } = await engine.getPageText(0);
      const { matches } = await engine.search(query);
      return {
        pageCount: document?.pageCount,
        sheetNames: document?.outline.map(({ title }) => title),
        fullText: fullText.replace(/\s+/gu, " "),
        spans: spans.map(({ text, cell, tableCell, rect }) => ({ text, cell, tableCell, rect })),
        searchPages: [...new Set(matches.map(({ pageIndex }) => pageIndex + 1))],
      };
    }, query);
    expect(actual.pageCount, "page count").toBe(1);
    if (fixture.format === "docx") expectDocx(actual.fullText, actual.spans);
    else expectXlsx(actual.sheetNames, actual.spans);
    expect(actual.searchPages, "search hit pages").toEqual([1]);
  });
}

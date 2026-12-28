import { expect, test } from "vitest";
import { createDocxRunBudget } from "../../src/adapters/docx/docx-run-limits.js";
import { parsePptxArchive } from "../../src/adapters/pptx/pptx-parser.js";
import { parseXlsxArchive } from "../../src/adapters/xlsx/xlsx-parser.js";
import { getMessages } from "../../src/i18n.js";
import * as warningsKo from "../../src/i18n-warnings-ko.js";
import {
  dynamicWarningWorkbook,
  warningPresentation,
  warningSheetName,
} from "./office-warning-fixture.js";

const format = (text: string, locale: "ko" | "en" = "ko") =>
  warningsKo.formatOfficeWarning?.(text, getMessages(locale).ui) ?? text;

test("localizes actual XLSX warnings without losing quotes, markup-like text, or replacement tokens #2462", async () => {
  const book = await parseXlsxArchive(dynamicWarningWorkbook(), "warnings.xlsx");
  const originals = book.warnings ?? [];
  expect(originals).toContain(
    `Sheet "${warningSheetName}" contains threaded comments which are not yet supported.`,
  );
  const korean = originals.map((text) => format(text));
  expect(korean).toContain(`시트 “${warningSheetName}”의 스레드 댓글은 아직 지원하지 않습니다.`);
  expect(korean).toContain(
    `시트 “${warningSheetName}”의 수식 셀 1개는 저장된 결과가 없어 빈칸으로 표시합니다. 스프레드시트 앱에서 다시 계산한 후 저장하세요.`,
  );
  expect(originals.map((text) => format(text, "en"))).toEqual(originals);
});

test("localizes strings produced by the DOCX run budget and PPTX summary #2462", async () => {
  const originals: string[] = [];
  createDocxRunBudget({ maxHyperlinkLength: 4, warnings: originals }).internHyperlink(
    "https://example.test",
  );
  expect(originals.map((text) => format(text))).toEqual([
    "DOCX 링크 길이 한도(4자)를 초과한 링크를 생략했습니다.",
  ]);
  const { warnings = [] } = await parsePptxArchive(warningPresentation(), "warning.pptx");
  expect(warnings.map((text) => format(text))).toEqual(
    expect.arrayContaining([
      "숨긴 슬라이드 1장을 건너뛰었습니다.",
      "중복 슬라이드 참조 1개를 건너뛰었습니다.",
    ]),
  );
});

test("formats PDF redaction report counts but leaves unknown and ambiguous warnings intact #2462 #2538", () => {
  const rasterized =
    "Page 5 uses Type 3 fonts and was turned into an image: none of its text can be searched, selected or copied any more.";
  const widened = "Page 7 removed 2 object(s) wholly because partial redaction was unavailable.";
  expect(format(rasterized)).toBe(
    "5쪽은 Type 3 글꼴 때문에 이미지로 바뀌어 글자를 검색·선택·복사할 수 없습니다.",
  );
  expect(format(widened)).toBe("7쪽은 일부만 가릴 수 없어 개체 2개를 통째로 지웠습니다.");
  const malformed = widened.replace("2 object", "many object");
  expect(format(malformed)).toBe(malformed);
  const ambiguous = 'Sheet "x": unsupported form control "y": unsupported form control "z".';
  expect(format(ambiguous)).toBe(ambiguous);
});

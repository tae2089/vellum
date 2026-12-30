import { describe, expect, it } from "vitest";
import { dateElementText } from "../../src/adapters/docx/docx-page/body-fields.js";
import {
  localizeMonths,
  type MonthStyle,
  runLanguage,
} from "../../src/adapters/docx/docx-page/month-name.js";
import type { DocxBlock } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

const today = new Date(2026, 11, 3);
const english = dateElementText("monthLong", today) ?? "";

/** The month after localizing: `lead` is the text before it, `lang` the run's `w:lang`. */
function month(lead: string, lang = "", elsewhere = "", value = english) {
  const doc = parsedDocx([lead, elsewhere]);
  const block = doc.blocks[0] as Extract<DocxBlock, { kind: "paragraph" }>;
  const style = block.runs[0]?.style as MonthStyle;
  block.runs.push({ text: value, style: { ...style, monthName: lang } });
  localizeMonths(doc.blocks, today);
  localizeMonths(doc.blocks, today);
  return block.runs.at(-1)?.text;
}

describe("#3419 w:monthLong in the document language", () => {
  it("names the month in Korean among Korean text", () => {
    expect(month("오늘은 ")).toBe("12월");
    expect(month("", "", "본문은 한글")).toBe("12월");
    expect(month("", "en-US", "본문은 한글")).toBe("12월");
  });

  it("follows the run's own language and prefers non-English w:eastAsia", () => {
    expect(month("", "fr-FR")).toBe("décembre");
    expect(runLanguage('<w:rPr><w:lang w:val="en-US" w:eastAsia="ko-KR"/></w:rPr>')).toBe("ko-KR");
    expect(runLanguage('<w:rPr><w:lang w:val="en-US" w:eastAsia="ja-JP"/></w:rPr>')).toBe("ja-JP");
    expect(runLanguage('<w:rPr><w:lang w:val="fr-FR" w:eastAsia="ko-KR"/></w:rPr>')).toBe("fr-FR");
  });

  it("localizes all 12 English month names via Intl", () => {
    for (let m = 0; m < 12; m++) {
      const en = new Date(2026, m, 1).toLocaleString("en-US", { month: "long" });
      const expected = new Date(2026, m, 1).toLocaleString("ko-KR", { month: "long" });
      expect(month("날짜: ", "ko-KR", "", en)).toBe(expected);
    }
  });

  // An English document reads as before.
  it("keeps English in an English document", () => {
    expect(month("Today is ", "en-US", "English body")).toBe("December");
  });
});

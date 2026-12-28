import { describe, expect, it } from "vitest";
import { dateElementText } from "../../src/adapters/docx/docx-page/body-fields.js";
import { localizeMonths, type MonthStyle } from "../../src/adapters/docx/docx-page/month-name.js";
import type { DocxBlock } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

const today = new Date(2026, 11, 3);
const english = dateElementText("monthLong", today) ?? "";

/** The month after localizing: `lead` is the text before it, `lang` the run's `w:lang`. */
function month(lead: string, lang = "", elsewhere = "") {
  const doc = parsedDocx([lead, elsewhere]);
  const block = doc.blocks[0] as Extract<DocxBlock, { kind: "paragraph" }>;
  const style = block.runs[0]?.style as MonthStyle;
  block.runs.push({ text: english, style: { ...style, monthName: lang } });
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

  it("follows the run's own language", () => {
    expect(month("", "fr-FR")).toBe("décembre");
  });

  // An English document reads as before.
  it("keeps English in an English document", () => {
    expect(month("Today is ", "en-US", "English body")).toBe("December");
  });
});

import { describe, expect, it } from "vitest";
import {
  parseXlsxHeaderCodes,
  readXlsxHeaderFooter,
} from "../../src/adapters/xlsx/xlsx-page/header-footer.js";
import { drawXlsxHeaderFooter } from "../../src/adapters/xlsx/xlsx-page/header-footer-draw.js";
import { parseXlsxPrintSettings } from "../../src/adapters/xlsx/xlsx-print-settings.js";
import type { XlsxSheet } from "../../src/adapters/xlsx/xlsx-types.js";
import { documentWarnings } from "../../src/document-warnings.js";

const numbering = { page: 2, total: 5, first: false, sheetName: "매출", fileName: "a.xlsx" };
const texts = (code: string) => {
  const sections = parseXlsxHeaderCodes(code, numbering);
  return Object.fromEntries(
    Object.entries(sections).map(([name, lines]) => [
      name,
      lines.map((line) => line.map((part) => part.text).join("")).join("\n"),
    ]),
  );
};
const settings = (xml: string) => {
  const sheet = { name: "매출" } as XlsxSheet;
  const warnings: string[] = [];
  parseXlsxPrintSettings("", xml, sheet, warnings);
  return { print: sheet.printSettings, warnings };
};

describe("XLSX print header and footer #3399", () => {
  it("fills the codes of each section", () => {
    expect(texts('&L&"Arial,Bold"&14&A&C&P / &N&R&F && R&B굵게')).toEqual({
      left: "매출",
      center: "2 / 5",
      right: "a.xlsx & R굵게",
    });
    expect(texts("그냥 가운데\n둘째 줄&P+10")).toMatchObject({ center: "그냥 가운데\n둘째 줄12" });
    expect(texts("&KFF0000&G&Z끝").center).toBe("끝");
  });

  it.each(["\r", "\n", "\r\n"])(
    "keeps print line breaks and formatting for %j #4260",
    (newline) => {
      const sections = parseXlsxHeaderCodes(
        `&L&BLeft${newline}Next&C&14Center${newline}${newline}Last&R&P${newline}End`,
        numbering,
      );
      expect(sections.left).toMatchObject([
        [{ text: "Left", bold: true }],
        [{ text: "Next", bold: true }],
      ]);
      expect(sections.center).toMatchObject([
        [{ text: "Center", size: 14 }],
        [],
        [{ text: "Last", size: 14 }],
      ]);
      expect(sections.right).toMatchObject([
        [{ text: "2", bold: false }],
        [{ text: "End", bold: false }],
      ]);
    },
  );

  it("toggles each underline independently and resets formatting on section changes #4261", () => {
    const sections = parseXlsxHeaderCodes(
      "&L&B&I&S&Uone&Etwo&Ethree&Uplain&C&Edouble&Eplain&R&Edouble&Uoverlap&Udouble&Enone",
      numbering,
    );
    expect(sections.left[0]).toMatchObject([
      {
        text: "one",
        underline: true,
        doubleUnderline: false,
        bold: true,
        italic: true,
        strike: true,
      },
      {
        text: "two",
        underline: true,
        doubleUnderline: true,
        bold: true,
        italic: true,
        strike: true,
      },
      {
        text: "three",
        underline: true,
        doubleUnderline: false,
        bold: true,
        italic: true,
        strike: true,
      },
      { text: "plain", underline: false, doubleUnderline: false },
    ]);
    expect(sections.center[0]).toMatchObject([
      {
        text: "double",
        underline: false,
        doubleUnderline: true,
        bold: false,
        italic: false,
        strike: false,
      },
      { text: "plain", underline: false, doubleUnderline: false },
    ]);
    expect(sections.right[0]).toMatchObject([
      { text: "double", underline: false, doubleUnderline: true },
      { text: "overlap", underline: true, doubleUnderline: true },
      { text: "double", underline: false, doubleUnderline: true },
      { text: "none", underline: false, doubleUnderline: false },
    ]);
  });

  it("draws one stroke for U and two separated strokes for E without duplicating the first #4261", () => {
    const saved = readXlsxHeaderFooter(
      "<headerFooter><oddHeader>&amp;L&amp;Uone&amp;Etwo&amp;Udouble&amp;Eplain</oddHeader></headerFooter>",
    );
    if (!saved) throw new Error("no header");
    const strokes: Array<[number, number, number, number]> = [];
    const ctx = {
      save() {},
      restore() {},
      measureText: () => ({ width: 30 }),
      fillText() {},
      fillRect: (x: number, y: number, width: number, height: number) => {
        strokes.push([x, y, width, height]);
      },
    } as unknown as CanvasRenderingContext2D;
    drawXlsxHeaderFooter(
      ctx,
      saved,
      numbering,
      { width: 800, height: 1000, left: 70, right: 730, scale: 1 },
      "sans-serif",
    );

    expect(strokes.map(([x, , width]) => [x, width])).toEqual([
      [70, 30],
      [100, 30],
      [100, 30],
      [130, 30],
      [130, 30],
    ]);
    const firstDoubleStroke = strokes[1];
    if (!firstDoubleStroke) throw new Error("missing underline stroke");
    const [, firstY, , thickness] = firstDoubleStroke;
    expect(strokes[2]?.[1]).toBeGreaterThan(firstY + thickness);
  });

  it("draws left, center and right between the margins and keeps odd and even apart", () => {
    const saved = readXlsxHeaderFooter(
      '<headerFooter differentOddEven="1"><oddHeader>&amp;L홀수</oddHeader><evenHeader>&amp;L짝수</evenHeader><evenFooter>&amp;R&amp;P</evenFooter></headerFooter>',
    );
    if (!saved) throw new Error("no header");
    const painted: Array<[string, number, number]> = [];
    const ctx = {
      font: "",
      fillStyle: "",
      save() {},
      restore() {},
      fillRect() {},
      measureText: (text: string) => ({ width: text.length * 10 }),
      fillText: (text: string, x: number, y: number) => painted.push([text, x, Math.round(y)]),
    } as unknown as CanvasRenderingContext2D;
    const paper = { width: 800, height: 1000, left: 70, right: 730, scale: 1 };
    drawXlsxHeaderFooter(ctx, saved, numbering, paper, "sans-serif");
    expect(painted.map(([text, x]) => [text, x])).toEqual([
      ["짝수", 70],
      ["2", 720],
    ]);
    expect(painted[0]?.[2]).toBeLessThan(60);
    expect(painted[1]?.[2]).toBeGreaterThan(940);
  });

  it("warns only about a header picture, and leaves room when no margins are saved", () => {
    const plain = settings("<headerFooter><oddHeader>&amp;C제목</oddHeader></headerFooter>");
    expect(plain.warnings).toEqual([]);
    expect(plain.print?.margins?.top).toBe(0.75);
    const picture = settings("<headerFooter><oddHeader>&amp;L&amp;G</oddHeader></headerFooter>");
    expect(picture.warnings).toEqual([documentWarnings.xlsxHeaderFooter]);
  });

  it("alignWithMargins=0 uses both normal paper insets without changing default margin alignment #3553", () => {
    const places = (attr: string) => {
      const saved = readXlsxHeaderFooter(
        `<headerFooter ${attr}><oddHeader>&amp;Lleft&amp;Cmid&amp;Rright</oddHeader><oddFooter>&amp;Lfoot</oddFooter></headerFooter>`,
      );
      if (!saved) throw new Error("no header");
      const xCoords: number[] = [];
      const ctx = {
        save() {},
        restore() {},
        measureText: () => ({ width: 40 }),
        fillText: (_text: string, x: number) => xCoords.push(Math.round(x)),
      } as unknown as CanvasRenderingContext2D;
      drawXlsxHeaderFooter(
        ctx,
        saved,
        numbering,
        { width: 800, height: 1000, left: 192, right: 700, scale: 1 },
        "sans-serif",
      );
      return xCoords;
    };
    expect(places("")).toEqual([192, 426, 660, 192]);
    expect(places('alignWithMargins="true"')).toEqual([192, 426, 660, 192]);
    expect(places('alignWithMargins="0"')).toEqual([67, 380, 693, 67]);
    expect(places('alignWithMargins="false"')).toEqual([67, 380, 693, 67]);
  });

  // Sheets without a header print as before.
  it("changes nothing for a sheet without header text", () => {
    for (const xml of [
      "<sheetData/>",
      "<headerFooter/>",
      "<headerFooter><oddHeader></oddHeader></headerFooter>",
    ]) {
      expect(settings(xml).print).toEqual({});
    }
  });
});

import { describe, expect, it, vi } from "vitest";
import { layoutDocxDocument } from "../src/adapters/docx/docx-layout.js";
import { layoutParagraphIntoLines } from "../src/adapters/docx/docx-layout-extras.js";
import { parseDocxTable } from "../src/adapters/docx/docx-table-parser.js";
import {
  DEFAULT_PAGE_SETUP,
  DEFAULT_RUN_STYLE,
  type DocxParagraph,
} from "../src/adapters/docx/docx-types.js";
import { parseGraphicTable } from "../src/adapters/pptx/pptx-helpers.js";
import { drawPptxTable } from "../src/adapters/pptx/pptx-table-render.js";
import { parsePptxParagraph } from "../src/adapters/pptx/pptx-text-parse.js";
import type { PptxThemeColors } from "../src/adapters/pptx/pptx-theme.js";

const TEST_THEME: PptxThemeColors = new Map<string, string>([
  ["dk1", "#000000"],
  ["lt1", "#ffffff"],
  ["dk2", "#1f2937"],
  ["lt2", "#f3f4f6"],
  ["accent1", "#2563eb"],
  ["accent2", "#16a34a"],
  ["accent3", "#d97706"],
  ["accent4", "#7c3aed"],
  ["accent5", "#0891b2"],
  ["accent6", "#dc2626"],
  ["hlink", "#2563eb"],
  ["folHlink", "#7c3aed"],
]);

describe("Batch D — DOCX & PPTX fidelity (#718, #719, #726, #728)", () => {
  it("#718: wraps tabbed long Korean paragraph with hanging indent continuation", () => {
    const body =
      "계약조항본문내용을길게작성하여탭위치가있는문단도본문너비에맞춰자연스럽게줄바꿈되는지확인합니다".repeat(
        3,
      );
    const para: DocxParagraph = {
      kind: "paragraph",
      runs: [{ text: `1.\t${body}`, style: { ...DEFAULT_RUN_STYLE, fontSize: 11 } }],
      headingLevel: null,
      align: "left",
      indentLeft: 36,
      firstLineIndent: -18,
      tabs: [{ posPt: 36, align: "left" }],
      spaceBefore: 0,
      spaceAfter: 0,
    };
    const laid = layoutParagraphIntoLines(para, 54, 54, 487);
    expect(laid.lines.length).toBeGreaterThanOrEqual(3);
    for (const line of laid.lines) {
      expect(line.width).toBeLessThanOrEqual(487);
    }
    // Continuation lines start at left/hanging indent (x = 54 + 36 = 90), not 54 + 18 = 72.
    expect(laid.lines[0]?.x).toBeCloseTo(72, 1);
    expect(laid.lines[1]?.x).toBeCloseTo(90, 1);
  });

  it("#719: preserves images, shapes, and charts inside DOCX table cells and grows row height", () => {
    const tblXml = `<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:tcPr/><w:p><w:r><w:t>Cell text</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;
    const table = parseDocxTable(tblXml, () => [
      {
        kind: "paragraph",
        runs: [{ text: "Cell text", style: DEFAULT_RUN_STYLE }],
        headingLevel: null,
        align: "left",
        indentLeft: 0,
        spaceBefore: 0,
        spaceAfter: 0,
      },
      { kind: "image", mediaPath: "word/media/seal.png", widthPt: 80, heightPt: 60 },
      { kind: "shape", shapeType: "roundRect", widthPt: 60, heightPt: 30, fill: "#dbeafe" },
      {
        kind: "chart",
        widthPt: 120,
        heightPt: 50,
        chart: {
          type: "bar",
          title: "Q1",
          categories: ["A"],
          series: [{ name: "S1", values: [10] }],
        },
      },
    ]);
    expect(table.rows[0]?.[0]?.media).toHaveLength(3);

    const layout = layoutDocxDocument({
      title: "tbl-media",
      pageSetup: DEFAULT_PAGE_SETUP,
      blocks: [table],
      headerText: "",
      footerText: "",
      media: new Map(),
      comments: [],
    });
    const page = layout.pages[0];
    expect(page?.images).toHaveLength(1);
    expect(page?.shapes).toHaveLength(1);
    expect(page?.charts).toHaveLength(1);
    // Row height must include text + 60 + 30 + 50 media heights.
    expect(page?.cells[0]?.height ?? 0).toBeGreaterThanOrEqual(155);
  });

  it("#726: parses and renders PPTX table cell styles (fontSize, color, bold, align, fill, borders) and merges", () => {
    const frameXml = `<p:graphicFrame><a:graphic><a:graphicData><a:tbl>
      <a:tblGrid><a:gridCol w="1905000"/><a:gridCol w="1905000"/></a:tblGrid>
      <a:tr h="508000">
        <a:tc gridSpan="2"><a:txBody><a:p><a:pPr algn="ctr"/><a:r><a:rPr sz="2400" b="1"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:rPr><a:t>Merged Title</a:t></a:r></a:p></a:txBody><a:tcPr><a:solidFill><a:srgbClr val="000080"/></a:solidFill><a:lnL w="19050"><a:solidFill><a:srgbClr val="00FF00"/></a:solidFill></a:lnL></a:tcPr></a:tc>
        <a:tc hMerge="1"><a:txBody><a:p/></a:txBody></a:tc>
      </a:tr>
      <a:tr h="381000">
        <a:tc rowSpan="1"><a:txBody><a:p><a:pPr algn="r"/><a:r><a:rPr sz="1400"><a:solidFill><a:srgbClr val="112233"/></a:solidFill></a:rPr><a:t>Right</a:t></a:r></a:p></a:txBody></a:tc>
        <a:tc><a:txBody><a:p><a:r><a:t>Body</a:t></a:r></a:p></a:txBody></a:tc>
      </a:tr>
    </a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
    const tbl = parseGraphicTable(frameXml, { x: 20, y: 20, width: 300, height: 100 }, TEST_THEME);
    expect(tbl).not.toBeNull();
    const header = tbl?.cells?.[0]?.[0];
    expect(header?.colSpan).toBe(2);
    expect(header?.fontSize).toBe(24);
    expect(header?.bold).toBe(true);
    expect(header?.color?.toLowerCase()).toBe("#ff0000");
    expect(header?.fillColor?.toLowerCase()).toBe("#000080");
    expect(header?.align).toBe("center");
    expect(header?.borderColor?.toLowerCase()).toBe("#00ff00");
    expect(tbl?.cells?.[0]?.[1]?.hMerge).toBe(true);

    const fillRect = vi.fn();
    const fillText = vi.fn();
    const strokeRect = vi.fn();
    const ctx = {
      fillRect,
      fillText,
      strokeRect,
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 0,
      font: "",
      textBaseline: "",
      textAlign: "",
    } as unknown as CanvasRenderingContext2D;
    if (!tbl) throw new Error("expected table");
    drawPptxTable(ctx, tbl, "sans-serif");
    // 3 visible cells (merged title spans 2 cols + 2 body cells), skipping hMerge covered cell.
    expect(fillRect).toHaveBeenCalledTimes(3);
    expect(fillRect).toHaveBeenNthCalledWith(1, 20, 20, 300, expect.any(Number));
    expect(fillText).toHaveBeenCalledWith("Merged Title", expect.any(Number), expect.any(Number));
  });

  it("#728: resets deeper PPTX list counters on parent item and formats Roman/circled/paren/Korean bullets", () => {
    const counters = new Map<string, number>();
    const parse = (lvl: number, type: string, text: string) =>
      parsePptxParagraph(
        `<a:p><a:pPr lvl="${lvl}"><a:buAutoNum type="${type}"/></a:pPr><a:r><a:t>${text}</a:t></a:r></a:p>`,
        TEST_THEME,
        1,
        counters,
      )?.listMarker;

    // Parent 1 (가.) -> sub a., b. -> Parent 2 (나.) -> sub MUST reset to a.!
    expect(parse(0, "ganadaPeriod", "첫째")).toBe("가.");
    expect(parse(1, "alphaLcPeriod", "하위1")).toBe("a.");
    expect(parse(1, "alphaLcPeriod", "하위2")).toBe("b.");
    expect(parse(0, "ganadaPeriod", "둘째")).toBe("나.");
    expect(parse(1, "alphaLcPeriod", "하위재시작")).toBe("a.");

    // Roman, circled, parenthesized formats
    const romanCounters = new Map<string, number>();
    const rParse = (type: string) =>
      parsePptxParagraph(
        `<a:p><a:pPr lvl="0"><a:buAutoNum type="${type}"/></a:pPr><a:r><a:t>x</a:t></a:r></a:p>`,
        TEST_THEME,
        1,
        romanCounters,
      )?.listMarker;
    expect(rParse("romanUcPeriod")).toBe("I.");
    expect(rParse("romanUcPeriod")).toBe("II.");
    expect(rParse("romanUcPeriod")).toBe("III.");
    expect(rParse("romanUcPeriod")).toBe("IV.");

    const circCounters = new Map<string, number>();
    const cParse = (type: string, startAt?: number) =>
      parsePptxParagraph(
        `<a:p><a:pPr lvl="0"><a:buAutoNum type="${type}"${startAt ? ` startAt="${startAt}"` : ""}/></a:pPr><a:r><a:t>x</a:t></a:r></a:p>`,
        TEST_THEME,
        1,
        circCounters,
      )?.listMarker;
    expect(cParse("circleNumDbPlain")).toBe("①");
    // Format change resets numbering per PowerPoint spec (#1474); verify each format with startAt.
    expect(cParse("alphaLcParenR")).toBe("a)");
    expect(cParse("alphaLcParenR")).toBe("b)");
    expect(cParse("romanLcParenBoth", 3)).toBe("(iii)");
  });
});

import { describe, expect, it } from "vitest";
import {
  createPdfFromMarkdown,
  extractPdfToMarkdown,
  extractPdfToSvg,
  extractStructuredData,
  type PageTextContent,
  type TextSpanBox,
  tableToCsv,
} from "../src/index.js";
import { stripInlineMarkdown } from "../src/pdf-convert-text.js";
import { decodeRawLatin1 } from "../src/pdf-raw-latin1.js";

function makePage(
  spans: Array<{ text: string; fontSize?: number; top?: number }>,
): PageTextContent {
  return {
    pageIndex: 0,
    pageWidth: 500,
    pageHeight: 200,
    fullText: spans.map((s) => s.text).join("\n"),
    spans: spans.map((s, i) => ({
      text: s.text,
      fontSize: s.fontSize ?? 12,
      rect: { left: 0, top: s.top ?? i * 0.2, width: 1, height: 0.1 },
      charStart: 0,
      charEnd: s.text.length,
    })),
  };
}

describe("Phase 96-5 — #1433 empty top-left table headers & timestamp/URL KV exclusion", () => {
  it("recognizes first row as header when top-left cell is omitted or blank", () => {
    const omittedTopLeft: TextSpanBox[] = [
      { pageIndex: 0, text: "1월", x: 140, y: 0, width: 30, height: 12 },
      { pageIndex: 0, text: "2월", x: 220, y: 0, width: 30, height: 12 },
      { pageIndex: 0, text: "매출", x: 40, y: 20, width: 30, height: 12 },
      { pageIndex: 0, text: "100", x: 140, y: 20, width: 30, height: 12 },
      { pageIndex: 0, text: "200", x: 220, y: 20, width: 30, height: 12 },
      { pageIndex: 0, text: "비용", x: 40, y: 40, width: 30, height: 12 },
      { pageIndex: 0, text: "60", x: 140, y: 40, width: 30, height: 12 },
      { pageIndex: 0, text: "80", x: 220, y: 40, width: 30, height: 12 },
    ];
    const res = extractStructuredData(omittedTopLeft);
    expect(res.tables).toHaveLength(1);
    expect(res.tables[0]?.headers).toEqual(["", "1월", "2월"]);
    expect(res.tables[0]?.rows).toEqual([
      ["매출", "100", "200"],
      ["비용", "60", "80"],
    ]);
    const table = res.tables[0];
    if (!table) throw new Error("Expected extracted table");
    expect(tableToCsv(table)).toBe(",1월,2월\n매출,100,200\n비용,60,80");

    // Explicit blank span at top-left produces the same result.
    const explicitBlank = extractStructuredData([
      { pageIndex: 0, text: "   ", x: 40, y: 0, width: 30, height: 12 },
      ...omittedTopLeft,
    ]);
    expect(explicitBlank.tables).toEqual(res.tables);
  });

  it("handles single data row and sparse subsequent rows under an empty top-left header", () => {
    const spans: TextSpanBox[] = [
      { pageIndex: 0, text: "1월", x: 140, y: 0, width: 30, height: 12 },
      { pageIndex: 0, text: "2월", x: 220, y: 0, width: 30, height: 12 },
      { pageIndex: 0, text: "매출", x: 40, y: 20, width: 30, height: 12 },
      { pageIndex: 0, text: "100", x: 140, y: 20, width: 30, height: 12 },
      { pageIndex: 0, text: "200", x: 220, y: 20, width: 30, height: 12 },
    ];
    const singleRow = extractStructuredData(spans);
    expect(singleRow.tables).toHaveLength(1);
    expect(singleRow.tables[0]?.headers).toEqual(["", "1월", "2월"]);
    expect(singleRow.tables[0]?.rows).toEqual([["매출", "100", "200"]]);

    const withSparse = extractStructuredData([
      ...spans,
      { pageIndex: 0, text: "이익", x: 40, y: 40, width: 30, height: 12 },
      { pageIndex: 0, text: "20", x: 220, y: 40, width: 30, height: 12 },
    ]);
    expect(withSparse.tables[0]?.rows).toEqual([
      ["매출", "100", "200"],
      ["이익", "", "20"],
    ]);
  });

  it("does not misclassify a normal non-empty-left row or right-aligned date as an empty-corner header", () => {
    const spans: TextSpanBox[] = [
      { pageIndex: 0, text: "2026-12-27", x: 220, y: 0, width: 60, height: 12 },
      { pageIndex: 0, text: "항목", x: 40, y: 20, width: 30, height: 12 },
      { pageIndex: 0, text: "비고", x: 220, y: 20, width: 30, height: 12 },
      { pageIndex: 0, text: "매출", x: 40, y: 40, width: 30, height: 12 },
      { pageIndex: 0, text: "100", x: 140, y: 40, width: 30, height: 12 },
      { pageIndex: 0, text: "200", x: 220, y: 40, width: 30, height: 12 },
      { pageIndex: 0, text: "비용", x: 40, y: 60, width: 30, height: 12 },
      { pageIndex: 0, text: "60", x: 140, y: 60, width: 30, height: 12 },
      { pageIndex: 0, text: "80", x: 220, y: 60, width: 30, height: 12 },
    ];
    const res = extractStructuredData(spans);
    expect(res.tables).toHaveLength(1);
    expect(res.tables[0]?.headers).toEqual(["매출", "100", "200"]);
    expect(res.tables[0]?.rows).toEqual([["비용", "60", "80"]]);
  });

  it("excludes timestamps and URLs from colon-delimited key-value extraction while keeping genuine KVs", () => {
    const lines = [
      "14:30",
      "09:05:12",
      "2026-12-27 09:00:00",
      "2026-12-27T09:00:00Z",
      "회의는 14:30에 시작합니다",
      "오전 09:30 ~ 오후 18:00",
      "https://example.com/a",
      "http://example.com:8080/path",
      "자세한 내용은 https://example.com/a 참고",
      "ftp://files.example.com/doc.pdf",
      "mailto:user@example.com",
      // Genuine key-value pairs whose values contain times or URLs must stay extracted:
      "회의 시간: 14:30",
      "Created At: 2026-12-27 09:00:00",
      "Website: https://example.com/a",
      "URL: http://example.com:8080",
      "Phase 1: 10 items",
      "이름：홍길동",
    ];
    const spans: TextSpanBox[] = lines.map((text, i) => ({
      pageIndex: 0,
      text,
      x: 40,
      y: i * 20,
      width: 240,
      height: 12,
    }));
    // Also verify 2-cell split URL / time exclusions vs valid 2-cell KV.
    const twoCellSpans: TextSpanBox[] = [
      { pageIndex: 0, text: "https:", x: 40, y: 400, width: 40, height: 12 },
      { pageIndex: 0, text: "//example.com", x: 120, y: 400, width: 90, height: 12 },
      { pageIndex: 0, text: "14:", x: 40, y: 420, width: 25, height: 12 },
      { pageIndex: 0, text: "30", x: 120, y: 420, width: 20, height: 12 },
      { pageIndex: 0, text: "Time:", x: 40, y: 440, width: 35, height: 12 },
      { pageIndex: 0, text: "14:30", x: 120, y: 440, width: 40, height: 12 },
    ];
    const res = extractStructuredData([...spans, ...twoCellSpans]);
    expect(res.keyValues).toEqual([
      { pageIndex: 0, key: "회의 시간", value: "14:30" },
      { pageIndex: 0, key: "Created At", value: "2026-12-27 09:00:00" },
      { pageIndex: 0, key: "Website", value: "https://example.com/a" },
      { pageIndex: 0, key: "URL", value: "http://example.com:8080" },
      { pageIndex: 0, key: "Phase 1", value: "10 items" },
      { pageIndex: 0, key: "이름", value: "홍길동" },
      { pageIndex: 0, key: "Time", value: "14:30" },
    ]);
    const ungrouped = res.ungroupedRows?.map((r) => r.text) ?? [];
    expect(ungrouped).toContain("14:30");
    expect(ungrouped).toContain("2026-12-27 09:00:00");
    expect(ungrouped).toContain("https://example.com/a");
    expect(ungrouped).toContain("자세한 내용은 https://example.com/a 참고");
  });
});

describe("Phase 96-5 — #1416 SVG whitespace preservation", () => {
  it("emits xml:space=preserve and white-space: pre and keeps exact space runs", () => {
    for (const text of ["A B", "A     B", "  A B  ", '  <tag>  &  "q"  ']) {
      const svg = extractPdfToSvg(makePage([{ text, fontSize: 12 }]));
      expect(svg).toContain('xml:space="preserve"');
      expect(svg).toContain('style="white-space: pre"');
    }
    const multiSpace = extractPdfToSvg(makePage([{ text: "A     B", fontSize: 12 }]));
    expect(multiSpace).toContain(">A     B</text>");
    const padded = extractPdfToSvg(makePage([{ text: "  A B  ", fontSize: 12 }]));
    expect(padded).toContain(">  A B  </text>");
  });
});

describe("Phase 96-5 — #1417 Markdown escaping & createPdfFromMarkdown roundtrip", () => {
  it("escapes literal 12pt # and * body tokens while keeping >=16pt headings", () => {
    const page = makePage([
      { text: "Section Title", fontSize: 18 },
      { text: "# 2026", fontSize: 12 },
      { text: "*all*", fontSize: 12 },
      { text: "**total**", fontSize: 12 },
      { text: "## line 1", fontSize: 12 },
      { text: "\\*literal\\*", fontSize: 12 },
      { text: "Heading *with* star", fontSize: 16 },
    ]);
    const md = extractPdfToMarkdown([page]);
    expect(md.split("\n\n")).toEqual([
      "## Section Title",
      "\\# 2026",
      "\\*all\\*",
      "\\*\\*total\\*\\*",
      "\\## line 1",
      "\\\\\\*literal\\\\\\*",
      "## Heading \\*with\\* star",
    ]);

    // Roundtrip back into PDF preserves body size (11pt /F1) and literal symbols without backslashes.
    const pdfRaw = decodeRawLatin1(createPdfFromMarkdown(md));
    expect(pdfRaw).toMatch(/\/F2 16 Tf[^\n]+\(Section Title\)/);
    expect(pdfRaw).toMatch(/\/F1 11 Tf[^\n]+\(# 2026\)/);
    expect(pdfRaw).toMatch(/\/F1 11 Tf[^\n]+\(\*all\*\)/);
    expect(pdfRaw).toMatch(/\/F1 11 Tf[^\n]+\(\*\*total\*\*\)/);
    expect(pdfRaw).toMatch(/\/F1 11 Tf[^\n]+\(## line 1\)/);
    expect(pdfRaw).toMatch(/\/F2 16 Tf[^\n]+\(Heading \*with\* star\)/);
    expect(pdfRaw).not.toMatch(/\/F2 20 Tf[^\n]+\(2026\)/);
    expect(pdfRaw).not.toMatch(/\/F2 16 Tf[^\n]+\(line 1\)/);
  });

  it("supports CommonMark backslash unescaping without breaking genuine emphasis or Windows paths", () => {
    expect(stripInlineMarkdown("\\# 2026").text).toBe("# 2026");
    expect(stripInlineMarkdown("\\*all\\*").text).toBe("*all*");
    expect(stripInlineMarkdown("\\*\\*total\\*\\*").text).toBe("**total**");
    expect(stripInlineMarkdown("*a \\* b*").text).toBe("a \\* b");
    expect(stripInlineMarkdown("plain **bold** plain").runs).toEqual([
      { text: "plain " },
      { text: "bold", bold: true },
      { text: " plain" },
    ]);
    expect(stripInlineMarkdown("C:\\Users\\name").text).toBe("C:\\Users\\name");
  });
});

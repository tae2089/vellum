import { describe, expect, it } from "vitest";
import { formatSelection, type SelectionPart } from "../src/controllers/selection-text.js";

function run(text: string, top = 0.1, pageIndex = 0, height = 0.02): SelectionPart {
  const source = `앞${text}뒤`;
  return {
    pageIndex,
    text,
    span: {
      text: source,
      rect: { left: 0.1, top, width: 0.2, height },
      fontSize: 12,
      charStart: 0,
      charEnd: source.length,
    },
  };
}

function cell(
  text: string,
  row: number,
  column: number,
  pageIndex = 0,
  sheetIndex = 0,
): SelectionPart {
  const part = run(text, 0.1, pageIndex);
  part.span.cell = { sheetIndex, row, column };
  return part;
}

describe("formatSelection", () => {
  it("joins partial runs with overlapping baselines and preserves selected whitespace", () => {
    expect(formatSelection([])).toBe("");
    expect(
      formatSelection([
        run("  선"),
        run("택", 0.107, 0, 0.01),
        run(" ", 0.103),
        run("", 0.9),
        run("영역 ", 0.1),
      ]),
    ).toBe("  선택 영역 ");
  });

  it("separates lightly overlapping lines and pages without duplicating source breaks", () => {
    expect(
      formatSelection([
        run("첫째"),
        run("둘째", 0.118),
        run("다음 쪽\r\n", 0.118, 1),
        run("셋째", 0.3, 1),
        run("\n끝", 0.4, 1),
      ]),
    ).toBe("첫째\n둘째\n다음 쪽\r\n셋째\n끝");
  });

  it("aligns leading and intermediate empty cells to each sheet's leftmost selected column", () => {
    expect(
      formatSelection([
        cell("D", 4, 4),
        cell("B", 5, 2),
        cell("D2", 5, 4),
        cell("C", 7, 3),
        cell("다음", 7, 7, 1, 1),
      ]),
    ).toBe("\t\tD\nB\t\tD2\n\n\tC\n다음");
  });

  it("preserves the column when a page break splits the same worksheet", () => {
    expect(formatSelection([cell("1", 399, 0), cell("2", 399, 1), cell("3", 400, 1, 1)])).toBe(
      "1\t2\n\t3",
    );
  });

  it("quotes each complete TSV field once, including fragments in the same cell", () => {
    expect(
      formatSelection([
        cell("한\t글", 1, 1),
        cell('a"', 1, 2),
        cell("b", 1, 2),
        cell("두\r\n줄", 1, 3),
        cell(" ", 1, 4),
      ]),
    ).toBe('"한\t글"\t"a""b"\t"두\r\n줄"\t ');
  });

  it("keeps chart labels and regular text outside the cell grid", () => {
    const label = run("범례");
    label.span.rect.left = 0.8;
    expect(formatSelection([cell("표", 0, 3), run("그림 "), label, run("설명", 0.4)])).toBe(
      "표\n그림 범례\n설명",
    );
  });

  it.each([
    [-1, 0],
    [0, -1],
    [0.5, 0],
    [0, 1.5],
    [1_048_576, 0],
    [0, 16_384],
    [Number.NaN, 0],
    [0, Number.POSITIVE_INFINITY],
  ])("falls back to text for invalid coordinates (%s, %s)", (row, column) => {
    expect(formatSelection([run("앞"), cell("중간", row, column), run("뒤")])).toBe("앞중간뒤");
  });

  it("bounds optional sparse padding without dropping text or required separators", () => {
    expect(formatSelection([cell("A", 0, 0), cell("B", 1_048_575, 16_383)])).toBe("A\nB");
    const parts = Array.from({ length: 1000 }, (_, i) =>
      cell("x", Math.floor(i / 2), (i % 2) * 16_383),
    );
    const result = formatSelection(parts);
    expect(result.length).toBeLessThanOrEqual(65_536 + parts.length * 2);
    expect(result.split("\n").map((row) => row.replace(/\t+/g, "\t"))).toEqual(
      Array.from({ length: 500 }, () => "x\tx"),
    );
  });
});

it("keeps runs together in each table cell but separates adjacent tables and pages", () => {
  const table = (text: string, tableIndex: number, column: number, page = 0) => {
    const part = run(text, 0.1, page);
    part.span.tableCell = { tableIndex, row: 0, column };
    return part;
  };
  expect(
    formatSelection([
      table("a", 0, 0),
      table("b", 0, 0),
      table("c", 0, 2),
      table("d", 1, 2),
      table("e", 1, 2, 1),
    ]),
  ).toBe("ab\t\tc\nd\ne");
});

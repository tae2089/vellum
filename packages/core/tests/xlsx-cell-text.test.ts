import { describe, expect, it } from "vitest";
import { buildOfficeSearchRegex, findPageTextMatches } from "../src/adapters/office-search.js";
import { getPptxSpanMeasurer } from "../src/adapters/pptx/pptx-text-render.js";
import { drawXlsxGridCells } from "../src/adapters/xlsx/xlsx-cell-draw.js";
import { parseXlsxStyles } from "../src/adapters/xlsx/xlsx-format.js";
import { computeXlsxOverflowWidth } from "../src/adapters/xlsx/xlsx-overlays.js";
import {
  buildXlsxPageSpans,
  computeXlsxGridLayout,
  resolveXlsxCellRect,
} from "../src/adapters/xlsx/xlsx-renderer.js";
import type { XlsxCell, XlsxSheet } from "../src/adapters/xlsx/xlsx-types.js";

type Point = { x: number; y: number };
type Box = { left: number; right: number; top: number; bottom: number };
type Drawn = Box & { text: string; color: string; size: number; clip: Box; steep: boolean };

// The measurer search uses outside a browser, so drawn and marked text are comparable.
const measure = getPptxSpanMeasurer();

/** Records where each string and line lands on the page, applying clip and rotation. */
function recorder() {
  let state = {
    font: "12px sans-serif",
    fillStyle: "",
    textAlign: "left",
    m: [1, 0, 0, 1, 0, 0],
    clip: { left: -1e9, right: 1e9, top: -1e9, bottom: 1e9 },
  };
  const stack: (typeof state)[] = [];
  const texts: Drawn[] = [];
  const lines: { from: Point; to: Point }[] = [];
  let path: Box = state.clip;
  let pen: Point = { x: 0, y: 0 };
  const at = (x: number, y: number): Point => ({
    x: state.m[0] * x + state.m[2] * y + state.m[4],
    y: state.m[1] * x + state.m[3] * y + state.m[5],
  });
  const size = () => Number(/([\d.]+)px/.exec(state.font)?.[1]);
  const textWidth = (t: string) => measure(t, size(), /\b(700|bold)\b/.test(state.font), false);
  const bounds = (ps: Point[]): Box => ({
    left: Math.min(...ps.map((p) => p.x)),
    right: Math.max(...ps.map((p) => p.x)),
    top: Math.min(...ps.map((p) => p.y)),
    bottom: Math.max(...ps.map((p) => p.y)),
  });
  const api: Record<string, unknown> = {
    save: () => stack.push({ ...state }),
    restore: () => {
      state = stack.pop() ?? state;
    },
    translate: (x: number, y: number) => {
      const p = at(x, y);
      state.m = [...state.m.slice(0, 4), p.x, p.y];
    },
    rotate: (a: number) => {
      const [ma, mb, mc, md, e, f] = state.m;
      const [c, s] = [Math.cos(a), Math.sin(a)];
      state.m = [ma * c + mc * s, mb * c + md * s, mc * c - ma * s, md * c - mb * s, e, f];
    },
    rect: (x: number, y: number, w: number, h: number) => {
      path = bounds([at(x, y), at(x + w, y + h)]);
    },
    clip: () => {
      state.clip = path;
    },
    moveTo: (x: number, y: number) => {
      pen = at(x, y);
    },
    lineTo: (x: number, y: number) => lines.push({ from: pen, to: at(x, y) }),
    measureText: (t: string) => ({ width: textWidth(t) }),
    fillText: (text: string, x: number, y: number) => {
      const w = textWidth(text);
      const h = size() / 2;
      const l = state.textAlign === "center" ? x - w / 2 : state.textAlign === "right" ? x - w : x;
      const corners = [at(l, y - h), at(l + w, y - h), at(l, y + h), at(l + w, y + h)];
      texts.push({
        text,
        color: state.fillStyle,
        size: size(),
        clip: state.clip,
        steep: Math.abs(state.m[1]) > 0.7,
        ...bounds(corners),
      });
    },
  };
  const ctx = new Proxy(api, {
    get: (t, k: string) => (k in t ? t[k] : k in state ? state[k as "font"] : () => undefined),
    set: (_t, k: string, v) => {
      if (k in state) (state as Record<string, unknown>)[k] = v;
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, texts, lines };
}

function sheetOf(cells: Partial<XlsxCell>[], extra: Partial<XlsxSheet> = {}): XlsxSheet {
  const map = new Map<string, XlsxCell>();
  for (const c of cells) {
    const cell = { row: 0, col: 0, ref: "", value: "", rawType: "s", ...c } as XlsxCell;
    map.set(`${cell.row}:${cell.col}`, cell);
  }
  return {
    name: "S",
    cells: map,
    rows: 1 + Math.max(...cells.map((c) => c.row ?? 0)),
    cols: 1 + Math.max(...cells.map((c) => c.col ?? 0)),
    merges: [],
    colWidths: new Map(),
    ...extra,
  };
}

function draw(sheet: XlsxSheet) {
  const { ctx, texts, lines } = recorder();
  const layout = computeXlsxGridLayout(sheet);
  drawXlsxGridCells(
    ctx,
    sheet,
    layout,
    "sans-serif",
    new Map(),
    (r, c, m) => resolveXlsxCellRect(layout, r, c, m),
    64,
    computeXlsxOverflowWidth,
  );
  const rect = (r: number, c: number) => {
    const b = resolveXlsxCellRect(layout, r, c, layout.mergeByOrigin.get(`${r}:${c}`));
    return { left: b.x, right: b.x + b.w, top: b.y, bottom: b.y + b.h };
  };
  const find = (text: string) => {
    const hit = texts.find((t) => t.text.trim() === text);
    if (!hit) throw new Error(`"${text}" not drawn: ${JSON.stringify(texts.map((t) => t.text))}`);
    return hit;
  };
  return { texts, lines, layout, rect, find };
}

function search(sheet: XlsxSheet, query: string) {
  const { layout, ...drawn } = draw(sheet);
  const { spans, fullText } = buildXlsxPageSpans(sheet, layout);
  const regex = buildOfficeSearchRegex(query);
  if (!regex) throw new Error("bad query");
  const boxes = findPageTextMatches(0, fullText, spans, regex).map((m) =>
    m.rects.map((r) => ({
      left: r.left * layout.width,
      right: (r.left + r.width) * layout.width,
      top: r.top * layout.height,
      bottom: (r.top + r.height) * layout.height,
    })),
  );
  return { ...drawn, layout, boxes };
}

const mid = (b: Box) => ({ x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2 });
const LONG = "a sentence far too long for its own column";

describe("XLSX text spills into empty neighbours", () => {
  it("shows long text of the last used column past the grid #2553", () => {
    const { find, rect } = draw(sheetOf([{ value: "x" }, { col: 1, value: LONG }]));
    const text = find(LONG);
    expect(text.right).toBeGreaterThan(rect(0, 1).right);
    expect(text.clip.right).toBeGreaterThanOrEqual(text.right);
  });

  it("spills right and centre aligned text to the left #2561", () => {
    for (const align of ["right", "center"] as const) {
      const cells = [
        { col: 3, value: LONG, align },
        { col: 6, value: "x" },
      ];
      const text = draw(sheetOf(cells)).find(LONG);
      expect(text.clip.left).toBeLessThanOrEqual(text.left);
      const blocked = draw(sheetOf([...cells, { col: 2, value: "stop" }]));
      expect(blocked.find(LONG).clip.left).toBeGreaterThanOrEqual(blocked.rect(0, 3).left);
    }
  });

  it("keeps right aligned text of the first column off the row header", () => {
    const { find, rect } = draw(sheetOf([{ value: LONG, align: "right" }]));
    expect(find(LONG).clip.left).toBeGreaterThanOrEqual(rect(0, 0).left);
  });

  it("spills to the page side the text runs towards in a right-to-left sheet", () => {
    const sheet = sheetOf(
      [
        { col: 0, value: "x" },
        { col: 3, value: LONG },
      ],
      { rightToLeft: true },
    );
    const text = draw(sheet).find(LONG);
    expect(text.clip.right).toBeGreaterThanOrEqual(text.right);
    const lastRight = draw(sheetOf([{ value: LONG, align: "right" }], { rightToLeft: true }));
    expect(lastRight.find(LONG).clip.left).toBeLessThanOrEqual(lastRight.find(LONG).left);
  });
});

describe("XLSX justified text #2562", () => {
  it("wraps, stretches every line but the last and grows the row", () => {
    const { xfs } = parseXlsxStyles(
      '<styleSheet><cellXfs><xf applyAlignment="1"><alignment horizontal="justify"/></xf></cellXfs></styleSheet>',
    );
    const value = "aaa bbb ccc ddd eee fff";
    const { texts, rect } = draw(sheetOf([{ ...xfs[0], value }]));
    const rows = [...new Set(texts.map((t) => mid(t).y))];
    expect(rows.length).toBeGreaterThan(1);
    const first = texts.filter((t) => mid(t).y === rows[0] && t.text.trim());
    const cell = rect(0, 0);
    expect(Math.max(...first.map((t) => t.right))).toBeCloseTo(cell.right - 8, 1);
    expect(texts.at(-1)?.right).toBeLessThan(cell.right - 12);
    expect(Math.max(...texts.map((t) => t.bottom))).toBeLessThanOrEqual(cell.bottom);
  });
});

describe("XLSX rotated text #2744", () => {
  const tall = { rowHeights: new Map([[0, 200]]) };
  const at = (cell: Partial<XlsxCell>) => {
    const d = draw(sheetOf([{ value: "Rotated", textRotation: 90, ...cell }], tall));
    return { ...d, text: d.find("Rotated"), cell: d.rect(0, 0) };
  };

  it("follows vertical and horizontal alignment", () => {
    const bottom = at({});
    expect(bottom.cell.bottom - bottom.text.bottom).toBeLessThan(10);
    const top = at({ vertAlign: "top" });
    expect(top.text.top - top.cell.top).toBeLessThan(10);
    const centre = at({ vertAlign: "center", align: "center" });
    expect(mid(centre.text).x).toBeCloseTo(mid(centre.cell).x, 1);
    expect(mid(centre.text).y).toBeCloseTo(mid(centre.cell).y, 1);
    const left = at({ align: "left" });
    const right = at({ align: "right" });
    expect(left.text.left - left.cell.left).toBeLessThan(14);
    expect(right.cell.right - right.text.right).toBeLessThan(14);
  });

  it("underlines along the text", () => {
    const { text, lines } = at({ underline: true });
    const line = lines.at(-1);
    if (!line) throw new Error("no underline");
    expect(line.from.x).toBeCloseTo(line.to.x, 3);
    expect(Math.abs(line.from.y - line.to.y)).toBeCloseTo(text.bottom - text.top, 1);
  });

  it("wraps at the cell height", () => {
    const value = "one two three four five six seven eight nine ten";
    const { texts, rect } = draw(sheetOf([{ value, textRotation: 90, wrapText: true }], tall));
    expect(texts.length).toBeGreaterThan(1);
    expect(texts.every((t) => t.steep)).toBe(true);
    expect(Math.min(...texts.map((t) => t.top))).toBeGreaterThanOrEqual(rect(0, 0).top);
    expect(mid(texts[0]).x).toBeLessThan(mid(texts[1]).x);
  });

  it("aligns and underlines stacked text", () => {
    const { texts, lines, rect } = draw(
      sheetOf([{ value: "가나", textRotation: 255, vertAlign: "top", underline: true }], tall),
    );
    expect(texts.map((t) => t.text)).toEqual(["가", "나"]);
    expect(texts[0].top - rect(0, 0).top).toBeLessThan(10);
    expect(lines).toHaveLength(2);
  });

  it("keeps a rotated number that fits the cell height", () => {
    const { texts } = draw(
      sheetOf([{ value: "20262027202820292030", rawType: "n", textRotation: 90 }], tall),
    );
    expect(texts[0].text).toBe("20262027202820292030");
  });
});

describe("XLSX rich text #2825", () => {
  const runs = [{ text: "red ", color: "#ff0000" }, { text: "plain" }];
  const rich = (cell: Partial<XlsxCell>, extra: Partial<XlsxSheet> = {}) =>
    draw(
      sheetOf([{ value: "red plain", runs, ...cell }], {
        rowHeights: new Map([[0, 120]]),
        ...extra,
      }),
    );

  it("follows vertical alignment", () => {
    const top = rich({ vertAlign: "top" });
    expect(top.find("red").top - top.rect(0, 0).top).toBeLessThan(10);
    const bottom = rich({});
    expect(bottom.rect(0, 0).bottom - bottom.find("red").bottom).toBeLessThan(10);
  });

  it("indents and rotates", () => {
    const plain = rich({}).find("red").left;
    expect(rich({ indent: 2 }).find("red").left - plain).toBe(16);
    const turned = rich({ textRotation: 90 });
    expect(turned.find("red").steep).toBe(true);
    expect(turned.find("red").top).toBeCloseTo(turned.find("plain").bottom, 3);
  });

  it("wraps across runs, keeping each run's own look", () => {
    const value = "one two three four five six";
    const { texts, rect } = rich(
      {
        value,
        wrapText: true,
        runs: [
          { text: "one two th", color: "#ff0000" },
          { text: "ree four five six", fontSize: 16 },
        ],
      },
      { rowHeights: undefined },
    );
    const rows = new Set(texts.map((t) => t.clip && mid(t).y));
    expect(rows.size).toBeGreaterThan(1);
    expect(texts.find((t) => t.text.endsWith("th"))?.color).toBe("#ff0000");
    expect(texts.find((t) => t.text.startsWith("ree"))?.size).toBe(16);
    const cell = rect(0, 0);
    for (const t of texts) {
      expect(t.right).toBeLessThanOrEqual(cell.right);
      expect(t.bottom).toBeLessThanOrEqual(cell.bottom);
    }
  });
});

describe("XLSX search highlight #2464", () => {
  const covers = (box: Box, text: Box) => {
    expect(box.left).toBeCloseTo(text.left, 0);
    expect(box.right).toBeCloseTo(text.right, 0);
    expect(mid(box).y).toBeCloseTo(mid(text).y, 0);
  };

  it("marks the word on its own wrapped line", () => {
    const value = "alpha bravo charlie delta";
    const { boxes, texts } = search(sheetOf([{ value, wrapText: true }]), "charlie");
    const line = texts.find((t) => t.text.startsWith("charlie"));
    if (!line) throw new Error("expected a line starting with charlie");
    expect(boxes).toHaveLength(1);
    expect(boxes[0]).toHaveLength(1);
    expect(mid(boxes[0][0]).y).toBeCloseTo(mid(line).y, 0);
    expect(boxes[0][0].left).toBeCloseTo(line.left, 0);
    expect(boxes[0][0].bottom - boxes[0][0].top).toBeLessThan(20);
  });

  it("marks one box per line when a match crosses a line break", () => {
    const { boxes } = search(
      sheetOf([{ value: "alpha bravo charlie delta", wrapText: true }]),
      "bravo charlie",
    );
    expect(boxes[0].length).toBeGreaterThan(1);
  });

  it("follows right aligned, rotated and rich text", () => {
    const right = search(sheetOf([{ value: "ab yz", align: "right" }]), "yz");
    expect(right.boxes[0][0].right).toBeCloseTo(right.find("ab yz").right, 0);
    const turned = search(
      sheetOf([{ value: "ab yz", textRotation: 90 }], { rowHeights: new Map([[0, 200]]) }),
      "yz",
    );
    expect(turned.boxes[0][0].top).toBeCloseTo(turned.find("ab yz").top, 0);
    const runs = [{ text: "ab " }, { text: "yz", fontSize: 20 }];
    const tall = { rowHeights: new Map([[0, 60]]) };
    const rich = search(sheetOf([{ value: "ab yz", runs }], tall), "yz");
    covers(rich.boxes[0][0], rich.find("yz"));
  });
});

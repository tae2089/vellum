import { describe, expect, it } from "vitest";
import { drawSheetControls } from "../src/adapters/xlsx/xlsx-objects.js";
import {
  buildXlsxPageSpans,
  computeXlsxGridLayout,
  type XlsxGridLayout,
} from "../src/adapters/xlsx/xlsx-renderer.js";
import type { XlsxSheet } from "../src/adapters/xlsx/xlsx-types.js";
import { type PaintOp, parseFixtureWorkbook, recordingContext } from "./xlsx-workbook-fixture.js";

interface ControlSpec {
  label?: string;
  type?: "Checkbox" | "Radio";
  style?: string;
  anchor?: string;
  /** Extra `x:ClientData` children. */
  data?: string;
  /** `formControlPr` attributes; when set, the control also gets a ctrlProp part. */
  prop?: string;
}

/** Column B, rows 2-4 (each fixture row is as tall as the layout default). */
const THREE_ROWS = "1,0,1,0,3,0,4,0";

async function sheetWith(specs: ControlSpec[]): Promise<XlsxSheet> {
  const shapes = specs.map(
    (s) =>
      `<v:shape style='${s.style ?? "position:absolute"}'><v:textbox><div>${s.label ?? "BOX"}</div></v:textbox><x:ClientData ObjectType="${s.type ?? "Checkbox"}"><x:Anchor>${s.anchor ?? THREE_ROWS}</x:Anchor>${s.data ?? ""}</x:ClientData></v:shape>`,
  );
  const props = specs.flatMap((s, i) => (s.prop === undefined ? [] : [{ i, attrs: s.prop }]));
  const controls = props.map(({ i }) => `<control name="C${i}" r:id="rC${i}"/>`).join("");
  const wb = await parseFixtureWorkbook(
    [
      {
        name: "S",
        rows: [["a", "b", "c"]],
        tail: `<legacyDrawing r:id="rVml"/><controls>${controls}</controls>`,
      },
    ],
    "",
    [
      {
        name: "xl/worksheets/_rels/sheet1.xml.rels",
        data: `<Relationships><Relationship Id="rVml" Type="vml" Target="../drawings/v.vml"/>${props
          .map(
            ({ i }) =>
              `<Relationship Id="rC${i}" Type="ctrlProp" Target="../ctrlProps/ctrlProp${i}.xml"/>`,
          )
          .join("")}</Relationships>`,
      },
      { name: "xl/drawings/v.vml", data: `<xml>${shapes.join("")}</xml>` },
      ...props.map(({ i, attrs }) => ({
        name: `xl/ctrlProps/ctrlProp${i}.xml`,
        data: `<formControlPr ${attrs}/>`,
      })),
    ],
  );
  return wb.sheets[0] as XlsxSheet;
}

function paint(sheet: XlsxSheet, layout: XlsxGridLayout = computeXlsxGridLayout(sheet)): PaintOp[] {
  const { ctx, ops } = recordingContext();
  drawSheetControls(ctx, sheet, layout, "sans-serif");
  return ops;
}

/** Fill colour of the box and whether a tick is drawn in it. */
async function boxLook(spec: ControlSpec) {
  const ops = paint(await sheetWith([spec]));
  return {
    fill: ops.find((o) => o.op === "rect")?.color,
    tick: ops.some((o) => o.op === "lineTo"),
  };
}

/** Rows are 20 tall and columns 100 wide, so B2 starts at (100, 20). */
const GRID = {
  rowStart: 0,
  rowEnd: 6,
  colXs: [0, 100, 200, 300],
  colWidths: [100, 100, 100, 100],
  rowYs: [0, 20, 40, 60, 80, 100],
  rowHeights: [20, 20, 20, 20, 20, 20],
} as unknown as XlsxGridLayout;

async function boxAt(spec: ControlSpec, layout = GRID) {
  const box = paint(await sheetWith([spec]), layout).find((o) => o.op === "strokeRect");
  if (!box) throw new Error("no checkbox was drawn");
  return { x: box.x, midY: box.y + box.h / 2 };
}

describe("xlsx form control state (#2636)", () => {
  it.each([
    ["VML", { data: "<x:Checked>2</x:Checked>" }],
    ["ctrlProp", { prop: 'objectType="CheckBox" checked="Mixed"' }],
  ])("draws a mixed %s checkbox unlike a checked or a cleared one", async (_source, spec) => {
    const mixed = await boxLook(spec);
    const checked = await boxLook({ data: "<x:Checked>1</x:Checked>" });
    const cleared = await boxLook({ data: "<x:Checked>0</x:Checked>" });
    expect(checked.tick).toBe(true);
    expect(mixed.tick).toBe(false);
    expect(mixed.fill).not.toBe(checked.fill);
    expect(mixed.fill).not.toBe(cleared.fill);
  });
});

describe("xlsx hidden form controls (#2638)", () => {
  it.each(["position:absolute;visibility:hidden", "VISIBILITY : Hidden ;z-index:1"])(
    "neither draws nor indexes a control styled %s",
    async (style) => {
      const sheet = await sheetWith([
        { label: "SHOWN", prop: 'objectType="CheckBox"' },
        { label: "SECRET", style, prop: 'objectType="CheckBox"' },
        { label: "LAST", prop: 'objectType="CheckBox" checked="Checked"' },
      ]);
      const ops = paint(sheet);
      expect(ops.filter((o) => o.op === "strokeRect")).toHaveLength(2);
      // The control after the hidden one keeps its own properties.
      expect(ops.filter((o) => o.op === "moveTo")).toHaveLength(1);
      const { fullText } = buildXlsxPageSpans(sheet, computeXlsxGridLayout(sheet));
      expect(fullText).toContain("SHOWN");
      expect(fullText).toContain("LAST");
      expect(fullText).not.toContain("SECRET");
    },
  );

  it("keeps a control whose style says it is visible", async () => {
    const ops = paint(await sheetWith([{ style: "visibility:visible" }]));
    expect(ops.filter((o) => o.op === "strokeRect")).toHaveLength(1);
  });

  it("does not grow the sheet for a hidden control", async () => {
    const sheet = await sheetWith([{ style: "visibility:hidden", anchor: "30,0,50,0,31,0,51,0" }]);
    expect(sheet.rows).toBeLessThan(50);
    expect(sheet.cols).toBeLessThan(30);
  });
});

describe("xlsx form control placement (#2639)", () => {
  it("moves the control by its anchor offsets", async () => {
    const base = await boxAt({});
    const moved = await boxAt({ anchor: "1,70,1,9,3,0,4,0" });
    expect(moved.x - base.x).toBe(70);
    expect(moved.midY - base.midY).toBe(9);
  });

  it("keeps an offset inside its column and row", async () => {
    const base = await boxAt({});
    const moved = await boxAt({ anchor: "1,900,1,900,3,0,4,0" });
    expect(moved.x - base.x).toBe(100);
    expect(moved.midY - base.midY).toBe(20);
  });

  it("measures the column offset from the right edge on a right-to-left sheet", async () => {
    const rtl = { ...GRID, colXs: [300, 200, 100, 0] } as XlsxGridLayout;
    const base = await boxAt({ anchor: "1,0,1,0,2,50,4,0" }, rtl);
    const moved = await boxAt({ anchor: "1,0,1,0,2,80,4,0" }, rtl);
    expect(moved.x - base.x).toBe(-30);
  });

  it("stays at its start column when it ends past the last drawn column", async () => {
    const wide = await boxAt({ anchor: "2,10,1,0,9,0,4,0" });
    const narrow = await boxAt({ anchor: "2,10,1,0,3,0,4,0" });
    expect(wide).toEqual(narrow);
  });

  it.each([
    ["ClientData", (v: string) => ({ data: `<x:TextVAlign>${v}</x:TextVAlign>` })],
    [
      "ctrlProp",
      (v: string) => ({ prop: `objectType="CheckBox" textVAlign="${v.toLowerCase()}"` }),
    ],
  ])("applies the vertical alignment from %s within the control area", async (_source, spec) => {
    const top = await boxAt(spec("Top"));
    const center = await boxAt(spec("Center"));
    const bottom = await boxAt(spec("Bottom"));
    // Rows 2-4 span y 20..80.
    expect(center.midY).toBe(50);
    expect(top.midY).toBeLessThan(40);
    expect(bottom.midY).toBeGreaterThan(60);
    expect(top.midY - 20).toBe(80 - bottom.midY);
  });

  it("aligns to the top when no vertical alignment is given", async () => {
    expect(await boxAt({})).toEqual(await boxAt({ data: "<x:TextVAlign>Top</x:TextVAlign>" }));
  });

  it("does not repeat a control on the next page when it ends at the page break", async () => {
    const nextPage = { ...GRID, rowStart: 4, rowEnd: 10 } as XlsxGridLayout;
    expect(paint(await sheetWith([{}]), nextPage)).toEqual([]);
  });
});

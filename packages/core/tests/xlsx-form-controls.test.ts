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

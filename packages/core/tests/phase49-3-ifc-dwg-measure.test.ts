import { describe, expect, it } from "vitest";
import {
  computeIfcScaleBar,
  DwgPreviewDocumentAdapter,
  IfcBimDocumentAdapter,
} from "../src/adapters/cad-bim-formats.js";
import { parseIfcStepDocument } from "../src/adapters/ifc-parser.js";
import { measurePolygonArea } from "../src/measurement.js";
import { measureAngleDeg, measureArcRadius } from "../src/measurement-cad.js";
import { computeSegmentIntersection } from "../src/measurement-snap.js";

function createMockCanvas() {
  return {
    width: 0,
    height: 0,
    style: { width: "", height: "" },
    getContext: () => ({
      save() {},
      restore() {},
      translate() {},
      rotate() {},
      scale() {},
      fillRect() {},
      strokeRect() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      fill() {},
      stroke() {},
      fillText() {},
      set fillStyle(_v: string) {},
      set strokeStyle(_v: string) {},
      set lineWidth(_v: number) {},
      set font(_v: string) {},
    }),
  } as unknown as HTMLCanvasElement;
}

describe("Phase 49-3 IFC, DWG & measurement fixes", () => {
  it("#1495 parses IFC SI length unit and computes matching scale bar (or omits when unknown)", () => {
    const mmIfc = [
      "ISO-10303-21;",
      "DATA;",
      "#1=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);",
      "ENDSEC;",
      "END-ISO-10303-21;",
    ].join("\n");
    expect(parseIfcStepDocument(mmIfc).lengthUnit).toBe("mm");
    const mIfc = mmIfc.replace(".MILLI.", "$");
    expect(parseIfcStepDocument(mIfc).lengthUnit).toBe("m");

    const bar10 = computeIfcScaleBar(10, "m");
    expect(bar10).toEqual({ barPx: 100, label: "10 m scale" });
    const barMm = computeIfcScaleBar(0.2, "mm");
    expect(barMm).toEqual({ barPx: 100, label: "500 mm scale" });
    expect(computeIfcScaleBar(10, undefined)).toBeNull();
    expect(computeIfcScaleBar(0, "m")).toBeNull();
  });

  it("#1400 applies 0/90/180/270° page rotation in IFC and DWG adapters", async () => {
    const ifc = [
      "ISO-10303-21;",
      "DATA;",
      "#1=IFCCARTESIANPOINT((0.,0.,0.));",
      "#2=IFCWALL('w1',$,'Wall',$,$,#1,$,$);",
      "ENDSEC;",
      "END-ISO-10303-21;",
    ].join("\n");
    const ifcAdapter = new IfcBimDocumentAdapter();
    await ifcAdapter.load(
      { bytes: new TextEncoder().encode(ifc), fileName: "t.ifc", mimeType: "model/ifc" },
      {},
    );
    const dwgBytes = new Uint8Array(306);
    dwgBytes.set(new TextEncoder().encode("AC1032"), 0);
    const dwgAdapter = new DwgPreviewDocumentAdapter();
    await dwgAdapter.load({ bytes: dwgBytes, fileName: "t.dwg", mimeType: "image/vnd.dwg" }, {});

    for (const adapter of [ifcAdapter, dwgAdapter]) {
      const c0 = createMockCanvas();
      await adapter.renderPage(0, c0, { scale: 1, devicePixelRatio: 1, rotation: 0 });
      expect([c0.width, c0.height]).toEqual([640, 440]);
      const c90 = createMockCanvas();
      await adapter.renderPage(0, c90, { scale: 1, devicePixelRatio: 1, rotation: 90 });
      expect([c90.width, c90.height]).toEqual([440, 640]);
      const c180 = createMockCanvas();
      await adapter.renderPage(0, c180, { scale: 1, devicePixelRatio: 1, rotation: 180 });
      expect([c180.width, c180.height]).toEqual([640, 440]);
      const c270 = createMockCanvas();
      await adapter.renderPage(0, c270, { scale: 1, devicePixelRatio: 1, rotation: 270 });
      expect([c270.width, c270.height]).toEqual([440, 640]);
    }
  });

  it("#1221 decodes IFC property values (\\X2\\, \\X\\, parens, quotes) and applies RefDirection rotation", () => {
    const ifc = [
      "ISO-10303-21;",
      "HEADER;",
      "FILE_SCHEMA(('IFC4'));",
      "ENDSEC;",
      "DATA;",
      "#1=IFCPROPERTYSINGLEVALUE('\\X2\\C7AC\\X0\\',$,IFCTEXT('\\X2\\CF58D06CB9ACD2B8\\X0\\'),$);",
      "#2=IFCPROPERTYSINGLEVALUE('Rating',$,IFCLABEL('2h (tested)'),$);",
      "#3=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('It''s'),$);",
      "#4=IFCPROPERTYSINGLEVALUE('Uml',$,IFCLABEL('w\\X\\E4rm'),$);",
      "#10=IFCCARTESIANPOINT((10.,0.,0.));",
      "#11=IFCDIRECTION((0.,1.,0.));",
      "#12=IFCAXIS2PLACEMENT3D(#10,$,#11);",
      "#13=IFCLOCALPLACEMENT($,#12);",
      "#14=IFCCARTESIANPOINT((5.,0.,0.));",
      "#15=IFCAXIS2PLACEMENT3D(#14,$,$);",
      "#16=IFCLOCALPLACEMENT(#13,#15);",
      "#20=IFCWALL('w1',$,'Rotated Wall',$,$,#16,$,$);",
      "ENDSEC;",
      "END-ISO-10303-21;",
    ].join("\n");
    const doc = parseIfcStepDocument(ifc);
    expect(doc.properties).toEqual([
      { name: "재", value: "콘크리트" },
      { name: "Rating", value: "2h (tested)" },
      { name: "Note", value: "It's" },
      { name: "Uml", value: "wärm" },
    ]);
    const wall = doc.entities[0];
    expect(wall?.point?.[0]).toBeCloseTo(10, 6);
    expect(wall?.point?.[1]).toBeCloseTo(5, 6);
  });

  it("#1353 keeps angle, circumcircle, and intersection scale-invariant while rejecting collinear/parallel", () => {
    for (const r of [1, 1e-5, 1e-7]) {
      const a = { x: r, y: 0 };
      const b = { x: 0, y: r };
      const c = { x: -r, y: 0 };
      expect(measureAngleDeg({ x: 0, y: 0 }, a, b).degrees, `angle r=${r}`).toBeCloseTo(90, 6);
      const arc = measureArcRadius(a, b, c);
      expect(arc?.radius, `arc r=${r}`).toBeCloseTo(r, 12);
      const hit = computeSegmentIntersection({ a: c, b: a }, { a: { x: 0, y: -r }, b });
      expect(hit?.x, `hit.x r=${r}`).toBeCloseTo(0, 12);
      expect(hit?.y, `hit.y r=${r}`).toBeCloseTo(0, 12);
    }
    expect(measureArcRadius({ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 })).toBeNull();
    expect(
      computeSegmentIntersection(
        { a: { x: 0, y: 0 }, b: { x: 1, y: 0 } },
        { a: { x: 0, y: 1 }, b: { x: 1, y: 1 } },
      ),
    ).toBeNull();
  });

  it("#1352 preserves polygon area under large translations, reversed winding, and scale", () => {
    const square = (x: number, d: number) => [
      { x, y: x },
      { x: x + d, y: x },
      { x: x + d, y: x + d },
      { x, y: x + d },
    ];
    expect(measurePolygonArea(square(0, 1))).toBeCloseTo(1, 12);
    expect(measurePolygonArea(square(1e8, 1))).toBeCloseTo(1, 6);
    expect(measurePolygonArea(square(0, 0.01))).toBeCloseTo(1e-4, 12);
    expect(measurePolygonArea(square(1e6, 0.01))).toBeCloseTo(1e-4, 9);
    expect(measurePolygonArea([...square(1e8, 1)].reverse())).toBeCloseTo(1, 6);
    expect(measurePolygonArea(square(1e8, 10), { pixelsPerUnit: 10, unit: "m" })).toBeCloseTo(1, 6);
  });
});

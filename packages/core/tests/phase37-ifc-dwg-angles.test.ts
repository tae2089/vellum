import { describe, expect, it } from "vitest";
import {
  DwgPreviewDocumentAdapter,
  IfcBimDocumentAdapter,
  inspectDwgFile,
  measureAngleDeg,
  measureArcRadius,
  parseIfcStepDocument,
} from "../src/index.js";

const SAMPLE_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('office.ifc','2026-12-25',('Architect'),('Vellum'),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1 = IFCPROJECT('0',#2,'HQ Tower','Office',$,$,$,$,$);
#10 = IFCCARTESIANPOINT((0.,0.,0.));
#11 = IFCCARTESIANPOINT((10.,0.,0.));
#12 = IFCCARTESIANPOINT((5.,6.,0.));
#20 = IFCWALL('w1',$,'North Wall',$,$,#10,$,$);
#21 = IFCCOLUMN('c1',$,'Col A1',$,$,#11,$,$);
#22 = IFCDOOR('d1',$,'Entry Door',$,$,#12,$,$);
#30 = IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('2HR'),$);
#40 = IFCRELCONTAINEDINSPATIALSTRUCTURE('r1',$,$,$,(#20,#21,#22),#1);
ENDSEC;
END-ISO-10303-21;`;

describe("phase 37.2 IFC BIM, DWG compatibility & CAD angle/arc measurement", () => {
  it("parses IFC STEP entities, relations, properties, and text content", async () => {
    const doc = parseIfcStepDocument(SAMPLE_IFC);
    expect(doc.schema).toBe("IFC4");
    expect(doc.entities).toHaveLength(4);
    expect(doc.relations).toHaveLength(1);
    expect(doc.relations[0]?.childIds).toEqual([20, 21, 22]);
    expect(doc.properties[0]).toEqual({ name: "FireRating", value: "2HR" });

    const adapter = new IfcBimDocumentAdapter();
    expect(adapter.canHandle("model/ifc", "office.ifc")).toBe(true);
    await adapter.load(
      {
        bytes: new TextEncoder().encode(SAMPLE_IFC),
        fileName: "office.ifc",
        mimeType: "model/ifc",
      },
      {},
    );
    const txt = await adapter.getTextContent(0);
    expect(txt.fullText).toContain("North Wall");
    expect(txt.fullText).toContain("FireRating: 2HR");
  });

  it("inspects valid and invalid DWG binary headers", async () => {
    const valid = new Uint8Array(64);
    valid.set(new TextEncoder().encode("AC1032"), 0);
    const info = inspectDwgFile(valid);
    expect(info.valid).toBe(true);
    expect(info.versionLabel).toContain("2018/2024");

    const bad = new TextEncoder().encode("NOTDWG123");
    expect(inspectDwgFile(bad).valid).toBe(false);

    const adapter = new DwgPreviewDocumentAdapter();
    expect(adapter.canHandle("", "floor.dwg")).toBe(true);
    await adapter.load({ bytes: valid, fileName: "floor.dwg", mimeType: "image/vnd.dwg" }, {});
    expect(adapter.getInspection()?.versionCode).toBe("AC1032");
  });

  it("measures CAD angles and 3-point arc radius/circumcircle accurately", () => {
    const right = measureAngleDeg({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 });
    expect(right.degrees).toBeCloseTo(90, 6);
    expect(right.reflexDegrees).toBeCloseTo(270, 6);

    const diag = measureAngleDeg({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 });
    expect(diag.degrees).toBeCloseTo(45, 6);

    const arc = measureArcRadius({ x: 5, y: 0 }, { x: 0, y: 5 }, { x: -5, y: 0 });
    expect(arc).not.toBeNull();
    expect(arc?.radius).toBeCloseTo(5, 6);
    expect(arc?.center.x).toBeCloseTo(0, 6);
    expect(arc?.center.y).toBeCloseTo(0, 6);
    expect(arc?.sweepDegrees).toBeCloseTo(180, 5);
    expect(arc?.arcLength).toBeCloseTo(Math.PI * 5, 5);

    expect(measureArcRadius({ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 })).toBeNull();
  });
});

it.each([1e-150, 1e4, 1e150])(
  "#4265 distinguishes small angles and angles close to 180 degrees at length %s",
  (length) => {
    const center = { x: 0, y: 0 };
    const a = { x: length, y: 0 };
    const skew = length * 1e-8;
    const acute = measureAngleDeg(center, a, { x: length, y: skew });
    const obtuse = measureAngleDeg(center, a, { x: -length, y: skew });
    expect(acute.radians).toBeCloseTo(1e-8, 15);
    expect(acute.reflexDegrees).toBeLessThan(360);
    expect(Math.PI - obtuse.radians).toBeCloseTo(1e-8, 15);
    expect(obtuse.degrees).toBeLessThan(180);
    expect(measureAngleDeg(center, a, a).degrees).toBe(0);
    expect(measureAngleDeg(center, a, { x: -length, y: 0 }).degrees).toBe(180);
    expect(measureAngleDeg(center, a, { x: 0, y: length }).degrees).toBe(90);
    expect(measureAngleDeg(center, a, center)).toEqual({
      degrees: 0,
      radians: 0,
      reflexDegrees: 360,
    });
  },
);

it("#4266 resolves the same circle for all point orders while preserving the requested arc", () => {
  const orders = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ] as const;
  const almostCollinear = [
    { x: 0, y: 0 },
    { x: 1, y: 1e-9 },
    { x: 2, y: 0 },
  ] as const;
  const circle = [
    { x: 1, y: 0 },
    { x: 0, y: 1 },
    { x: -1, y: 0 },
  ] as const;
  for (const [start, middle, end] of orders) {
    expect(
      measureArcRadius(almostCollinear[start], almostCollinear[middle], almostCollinear[end]),
    ).toBeNull();
    const arc = measureArcRadius(circle[start], circle[middle], circle[end]);
    expect(arc?.center.x).toBeCloseTo(0);
    expect(arc?.center.y).toBeCloseTo(0);
    expect(arc?.radius).toBeCloseTo(1);
    expect(arc?.sweepDegrees).toBeCloseTo(middle === 1 ? 180 : 270);
  }
});

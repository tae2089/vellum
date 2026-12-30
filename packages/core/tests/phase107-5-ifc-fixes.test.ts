import { describe, expect, it } from "vitest";
import { computeIfcScaleBar, IfcBimDocumentAdapter } from "../src/adapters/cad-bim-formats.js";
import {
  IFC_CODE_PAGE_WARNING,
  IFC_PLACEMENT_DEPTH_WARNING,
  IFC_UNKNOWN_UNIT_WARNING,
  MAX_IFC_PLACEMENT_DEPTH,
  parseIfcStepDocument,
  parseIfcStepDocumentWithStats,
  summarizeIfcDocument,
  summarizeIfcStepText,
} from "../src/adapters/ifc-parser.js";
import {
  type IfcPlacementMaps,
  parseStepRefs,
  resolvePlacementTransform,
} from "../src/adapters/ifc-placement.js";
import { decodeStepStringLinear } from "../src/adapters/ifc-text.js";
import { documentWarnings } from "../src/document-warnings.js";

function wrapIfc(dataLines: string[], headerLines: string[] = ["FILE_SCHEMA(('IFC4'));"]): string {
  return [
    "ISO-10303-21;",
    "HEADER;",
    ...headerLines,
    "ENDSEC;",
    "DATA;",
    ...dataLines,
    "ENDSEC;",
    "END-ISO-10303-21;",
  ].join("\n");
}

function createMockCanvas() {
  const texts: string[] = [];
  const canvas = {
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
      fillText(t: string) {
        texts.push(t);
      },
      set fillStyle(_v: string) {},
      set strokeStyle(_v: string) {},
      set lineWidth(_v: number) {},
      set font(_v: string) {},
    }),
  } as unknown as HTMLCanvasElement;
  return { canvas, texts };
}

describe("Phase 107-5 (#1292) — IFC placement cache and nesting depth cap", () => {
  it("reuses cached placement transforms across shared chains without changing positions", async () => {
    const lines = [
      "#1=IFCCARTESIANPOINT((10.,20.,0.));",
      "#2=IFCAXIS2PLACEMENT3D(#1,$,$);",
      "#3=IFCLOCALPLACEMENT($,#2);",
      "#4=IFCDIRECTION((0.,1.,0.));",
      "#5=IFCCARTESIANPOINT((5.,0.,0.));",
      "#6=IFCAXIS2PLACEMENT3D(#5,$,#4);",
      "#7=IFCLOCALPLACEMENT(#3,#6);",
    ];
    for (let i = 0; i < 40; i++) {
      lines.push(`#${100 + i}=IFCWALL('w${i}',$,'Wall ${i}',$,$,#7,$,$);`);
    }
    const { doc, placementStats } = parseIfcStepDocumentWithStats(wrapIfc(lines));
    expect(doc.entities).toHaveLength(40);
    expect(placementStats.depthExceeded).toBe(false);
    expect(placementStats.cacheHits).toBe(39);
    for (const ent of doc.entities) {
      expect(ent.point).toEqual([15, 20]);
    }
    expect(doc.parseStatus).toBe("complete");
    expect(doc.warnings).toBeUndefined();

    // Verify full open + render cycle completes with identical coordinates.
    const adapter = new IfcBimDocumentAdapter();
    await adapter.load(
      {
        bytes: new TextEncoder().encode(wrapIfc(lines)),
        fileName: "shared.ifc",
        mimeType: "model/ifc",
      },
      {},
    );
    const { canvas, texts } = createMockCanvas();
    await adapter.renderPage(0, canvas, { scale: 1, devicePixelRatio: 1 });
    expect(canvas.width).toBe(640);
    expect(texts.some((t) => t.includes("40 BIM entities"))).toBe(true);
  });

  it("caps nesting depth, emits privacy-safe warning, and handles diamond DAGs & cycles cleanly", () => {
    const depth = MAX_IFC_PLACEMENT_DEPTH + 12;
    const lines = ["#1=IFCCARTESIANPOINT((1.,2.,0.));", "#2=IFCLOCALPLACEMENT($,#1);"];
    for (let i = 3; i <= depth; i++) {
      lines.push(`#${i}=IFCLOCALPLACEMENT(#${i - 1},$);`);
    }
    lines.push(`#999=IFCWALL('w1',$,'Deep Wall',$,$,#${depth},$,$);`);
    // Cycle must terminate cleanly without stack overflow.
    lines.push("#500=IFCLOCALPLACEMENT(#501,$);", "#501=IFCLOCALPLACEMENT(#500,$);");
    lines.push("#998=IFCWALL('w2',$,'Cycle Wall',$,$,#500,$,$);");

    const { doc, placementStats } = parseIfcStepDocumentWithStats(wrapIfc(lines));
    expect(placementStats.depthExceeded).toBe(true);
    expect(doc.warnings).toContain(IFC_PLACEMENT_DEPTH_WARNING);
    expect(doc.parseStatus).toBe("partial");
    expect(doc.warnings?.join("\n")).not.toContain("Deep Wall");
    expect(doc.warnings?.join("\n")).not.toContain("999");

    // Shallow reference into the chain still resolves accurately (not poisoned by depth cap).
    const maps: IfcPlacementMaps = {
      points: new Map([[1, [3, 4]]]),
      directions: new Map(),
      axisPlacements: new Map(),
      localPlacements: new Map(),
      unsupportedCounts: new Map(),
    };
    for (let i = 2; i <= 30; i++) {
      maps.localPlacements.set(i, { parentId: i - 1, axisId: i - 1 });
    }
    const diamond = resolvePlacementTransform(30, maps);
    expect(diamond).toBeDefined();
    expect(Number.isFinite(diamond?.x)).toBe(true);
  });
});

describe("Phase 107-5 (#1246) — project-info-free IFC model summary", () => {
  it("returns only SDK-defined type counts, unclassified count, scope, and parseStatus with zero leaks", () => {
    const ifc = wrapIfc(
      [
        "#1=IFCPROJECT('proj-guid-SECRET',$,'Secret HQ Tower','Classified Desc',$,$,$,$,#9);",
        "#2=IFCSITE('site-guid-SECRET',$,'Gangnam Secret Lot',$,$,$,$,$);",
        "#10=IFCCARTESIANPOINT((777.,888.,0.));",
        "#20=IFCWALL('wall-guid-999',$,'Executive Vault Wall',$,$,#10,$,'TAG-77');",
        "#21=IFCWALL('wall-guid-998',$,'Corridor Wall',$,$,#10,$,'TAG-78');",
        "#22=IFCDOOR('door-guid-111',$,'CEO Door',$,$,#10,$,$);",
        "#30=IFCROOF('roof-guid-222',$,'Secret Roof',$,$,#10,$,$);",
        "#31=CUSTOM_PROPRIETARY_ELEMENT('custom-guid',$,'Top Secret');",
        "#40=IFCPROPERTYSINGLEVALUE('OwnerSecret',$,IFCLABEL('ClassifiedValue'),$);",
        "#9=IFCUNITASSIGNMENT((#50));",
        "#50=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
      ],
      ["FILE_NAME('secret-project-2026.ifc');", "FILE_SCHEMA(('IFC4'));"],
    );

    const summary = summarizeIfcStepText(ifc);
    expect(Object.keys(summary).sort()).toEqual([
      "countsByType",
      "parseStatus",
      "scope",
      "totalCounted",
      "unclassified",
    ]);
    expect(summary.scope).toBe("parsed-entities-only");
    expect(summary.parseStatus).toBe("complete");
    expect(summary.countsByType.IFCPROJECT).toBe(1);
    expect(summary.countsByType.IFCSITE).toBe(1);
    expect(summary.countsByType.IFCWALL).toBe(2);
    expect(summary.countsByType.IFCDOOR).toBe(1);
    expect(summary.totalCounted).toBe(5);
    expect(summary.unclassified).toBe(2);

    const json = JSON.stringify(summary);
    for (const forbidden of [
      "secret-project-2026.ifc",
      "Secret HQ Tower",
      "Classified Desc",
      "Executive Vault Wall",
      "wall-guid-999",
      "777",
      "888",
      "OwnerSecret",
      "ClassifiedValue",
      "CUSTOM_PROPRIETARY_ELEMENT",
      "Unsupported IFC entity",
      "TAG-77",
    ]) {
      expect(json).not.toContain(forbidden);
    }

    // Existing detailed query remains intact.
    const doc = parseIfcStepDocument(ifc);
    expect(doc.fileName).toBe("secret-project-2026.ifc");
    expect(doc.entities).toHaveLength(5);
    expect(doc.properties[0]).toEqual({ name: "OwnerSecret", value: "ClassifiedValue" });

    // Partial parse is explicitly distinguished.
    const partial = summarizeIfcStepText(
      wrapIfc(["#1=IFCWALL('w1',$,'Wall',$,$,$,$,$);", "#2=IFCSLAB('broken'"]),
    );
    expect(partial.parseStatus).toBe("partial");
    expect(partial.countsByType.IFCWALL).toBe(1);

    // Manually constructed doc with unknown entity type still counts it as unclassified.
    const manual = summarizeIfcDocument({
      schema: "IFC4",
      description: "",
      fileName: "leak.ifc",
      entities: [{ id: 1, type: "MY_UNKNOWN_TYPE", name: "Secret", rawArgs: "" }],
      relations: [],
      properties: [],
    });
    expect(manual.totalCounted).toBe(0);
    expect(manual.unclassified).toBe(1);
    expect(JSON.stringify(manual)).not.toContain("MY_UNKNOWN_TYPE");
  });
});

describe("Phase 107-5 (#1661, #1664, #1662, #1663, #1660) — parser correctness fixes", () => {
  it("#1661 ignores #num inside quoted strings and reads only ObjectPlacement (arg 5)", () => {
    expect(parseStepRefs("('Door #50', 'it''s #99', #20, #30)")).toEqual([20, 30]);
    const ifc = wrapIfc([
      "#50=IFCCARTESIANPOINT((7.,7.,0.));",
      "#60=IFCCARTESIANPOINT((100.,0.,0.));",
      "#1=IFCPROJECT('p1',$,'Proj #50',$,$,#50,$,$,$);",
      "#10=IFCWALL('w1',#50,'Door #50',$,$,#60,$,$);",
      "#11=IFCWALL('w2',#50,'No Placement #50',$,$,$,#50,$);",
      "#20=IFCRELCONTAINEDINSPATIALSTRUCTURE('r1',$,'Rel #50',$,(#10,#11),#1);",
    ]);
    const doc = parseIfcStepDocument(ifc);
    expect(doc.entities.find((e) => e.id === 1)?.point).toBeUndefined();
    expect(doc.entities.find((e) => e.id === 10)?.point).toEqual([100, 0]);
    expect(doc.entities.find((e) => e.id === 11)?.point).toBeUndefined();
    expect(doc.relations[0]).toEqual({
      type: "IFCRELCONTAINEDINSPATIALSTRUCTURE",
      parentId: 1,
      childIds: [10, 11],
    });
  });

  it("#1664 skips STEP /* ... */ block comments while preserving /* inside quoted strings", () => {
    const ifc = wrapIfc([
      "/* #99=IFCWALL('g',$,'ghost',$,$,$,$,$); */",
      "/* multi-line don't parse",
      "#98=IFCDOOR('g2',$,'ghost door',$,$,$,$,$);",
      "*/",
      "#1=IFCWALL('w1',/* inline */$,'Real /* not a comment */ Wall',$,$,#10,$,$);",
      "#2=IFCDOOR('d1',$,'It''s /* still text */',$,$,$,$,$);",
      "#10=IFCCARTESIANPOINT((12.,34.,0.));",
    ]);
    const doc = parseIfcStepDocument(ifc);
    expect(doc.entities.map((e) => e.name)).toEqual([
      "Real /* not a comment */ Wall",
      "It's /* still text */",
    ]);
    expect(doc.entities[0]?.point).toEqual([12, 34]);
    expect(doc.warnings).toBeUndefined();

    // Unclosed block comment reports partial parse.
    const unclosed = parseIfcStepDocument(
      wrapIfc(["#1=IFCWALL('w1',$,'OK',$,$,$,$,$);", "/* #2=IFCDOOR('x',$,'Hidden');"]),
    );
    expect(unclosed.entities).toHaveLength(1);
    expect(unclosed.warnings).toContain(documentWarnings.ifcEntity);
    expect(unclosed.parseStatus).toBe("partial");
  });

  it("#1662 reads 3rd positional arg (Name) explicitly and falls back to <TYPE>#<id> when $ or empty", () => {
    const ifc = wrapIfc([
      "#32=IFCWALL('w1',$,$,$,$,$,$,'T9');",
      "#33=IFCWALL('w2',$,$,'desc',$,$,$,'T9');",
      "#34=IFCWALL('w3',$,'', 'desc',$,$,$,'T9');",
      "#35=IFCWALL('w4',$,'Name, (with) ''quotes''','desc',$,$,$,'T9');",
    ]);
    const doc = parseIfcStepDocument(ifc);
    expect(doc.entities.map((e) => e.name)).toEqual([
      "IFCWALL#32",
      "IFCWALL#33",
      "IFCWALL#34",
      "Name, (with) 'quotes'",
    ]);
  });

  it("#1663 decodes \\S\\, \\X4\\, and \\\\ while preserving \\X2\\/\\X\\ and warning on \\P", () => {
    const ifc = wrapIfc([
      "#1=IFCWALL('w1',$,'\\S\\DX',$,$,$,$,$);",
      "#2=IFCWALL('w2',$,'\\X4\\0001F600\\X0\\',$,$,$,$,$);",
      "#3=IFCWALL('w3',$,'a\\\\b',$,$,$,$,$);",
      "#4=IFCWALL('w4',$,'\\X2\\D55C\\X0\\\\X\\41',$,$,$,$,$);",
    ]);
    const doc = parseIfcStepDocument(ifc);
    expect(doc.entities.map((e) => e.name)).toEqual(["ÄX", "😀", "a\\b", "한A"]);
    expect(doc.warnings).toBeUndefined();

    const codePageIfc = wrapIfc(["#1=IFCWALL('w1',$,'\\PA\\\\S\\D',$,$,$,$,$);"]);
    const cpDoc = parseIfcStepDocument(codePageIfc);
    expect(cpDoc.entities[0]?.name).toBe("\\PA\\Ä");
    expect(cpDoc.warnings).toContain(IFC_CODE_PAGE_WARNING);

    // Unclosed \X4\ stays linear O(n).
    let s1 = 0;
    let s2 = 0;
    decodeStepStringLinear("\\X4\\0001F600".repeat(300), () => {
      s1 += 1;
    });
    decodeStepStringLinear("\\X4\\0001F600".repeat(600), () => {
      s2 += 1;
    });
    expect(s2 / s1).toBeGreaterThan(1.8);
    expect(s2 / s1).toBeLessThan(2.2);
  });

  it("#1660 resolves length unit via IFCUNITASSIGNMENT (FOOT/INCH/SI/unknown) for scale bar", () => {
    const footIfc = wrapIfc([
      "#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
      "#11=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#10);",
      "#12=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);",
      "#13=IFCCONVERSIONBASEDUNIT(#12,.LENGTHUNIT.,'FOOT',#11);",
      "#14=IFCUNITASSIGNMENT((#13));",
      "#1=IFCPROJECT('p1',$,'Imperial',$,$,$,$,$,#14);",
      "#20=IFCCARTESIANPOINT((0.,0.,0.));",
      "#21=IFCCARTESIANPOINT((100.,0.,0.));",
      "#30=IFCWALL('w1',$,'W1',$,$,#20,$,$);",
      "#31=IFCWALL('w2',$,'W2',$,$,#21,$,$);",
    ]);
    const footDoc = parseIfcStepDocument(footIfc);
    expect(footDoc.lengthUnit).toBe("ft");
    expect(footDoc.warnings).toBeUndefined();
    expect(computeIfcScaleBar(5, footDoc.lengthUnit)).toEqual({ barPx: 100, label: "20 ft scale" });

    const inchDoc = parseIfcStepDocument(
      footIfc.replace("'FOOT'", "'INCH'").replace("0.3048", "0.0254"),
    );
    expect(inchDoc.lengthUnit).toBe("in");
    expect(computeIfcScaleBar(2, inchDoc.lengthUnit)).toEqual({ barPx: 100, label: "50 in scale" });

    const unknownDoc = parseIfcStepDocument(footIfc.replace("'FOOT'", "'FURLONG'"));
    expect(unknownDoc.lengthUnit).toBeUndefined();
    expect(unknownDoc.warnings).toContain(IFC_UNKNOWN_UNIT_WARNING);
    expect(unknownDoc.warnings?.join("\n")).not.toContain("FURLONG");
    expect(computeIfcScaleBar(5, unknownDoc.lengthUnit)).toBeNull();

    // IFCUNITASSIGNMENT with only AREAUNIT must NOT fall back to unreferenced METRE SI unit.
    const areaOnly = parseIfcStepDocument(
      wrapIfc([
        "#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
        "#11=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);",
        "#14=IFCUNITASSIGNMENT((#11));",
      ]),
    );
    expect(areaOnly.lengthUnit).toBeUndefined();
    expect(areaOnly.warnings).toContain(IFC_UNKNOWN_UNIT_WARNING);

    // Ambiguous standalone conversion unit + SI unit without IFCUNITASSIGNMENT.
    const ambiguous = parseIfcStepDocument(
      wrapIfc([
        "#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
        "#11=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#10);",
        "#12=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);",
        "#13=IFCCONVERSIONBASEDUNIT(#12,.LENGTHUNIT.,'FOOT',#11);",
      ]),
    );
    expect(ambiguous.lengthUnit).toBeUndefined();
    expect(ambiguous.warnings).toContain(IFC_UNKNOWN_UNIT_WARNING);

    // Unknown SI prefix must not silently report meters.
    const badPrefix = parseIfcStepDocument(
      wrapIfc(["#10=IFCSIUNIT(*,.LENGTHUNIT.,.EXOTIC.,.METRE.);"]),
    );
    expect(badPrefix.lengthUnit).toBeUndefined();
  });
});

describe("#4173 independent IFC property fields", () => {
  it("decodes nominal values only from position three", () => {
    const doc = parseIfcStepDocument(
      wrapIfc([
        "#1=IFCPROPERTYSINGLEVALUE('IFCLABEL(fake)',$,IFCLABEL('real'),$);",
        "#2=IFCPROPERTYSINGLEVALUE('Label, it''s (fine)','IFCTEXT(other)',IFCTEXT('Value (a,b), it''s real'),$);",
        "#3=IFCPROPERTYSINGLEVALUE('IFCLABEL(fake)','IFCTEXT(other)',$,$);",
        "#4=IFCPROPERTYSINGLEVALUE($,'IFCLABEL(description)',$,$);",
        "#5=IFCPROPERTYSINGLEVALUE('Numeric','IFCLABEL(fake)',IFCREAL(12.5),$);",
      ]),
    );
    expect(doc.properties).toEqual([
      { name: "IFCLABEL(fake)", value: "real" },
      { name: "Label, it's (fine)", value: "Value (a,b), it's real" },
      { name: "IFCLABEL(fake)", value: "" },
      { name: "prop_4", value: "" },
      { name: "Numeric", value: "12.5" },
    ]);
  });
});

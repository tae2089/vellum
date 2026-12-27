import { describe, expect, it } from "vitest";
import {
  buildMeasurementShareSummary,
  calibrateScaleFromReference,
  collectVisibleDxfSnapTargets,
  compareMeasurementsToReferenceScale,
  compareMeasurementToReferenceScale,
  computeMeasurementValue,
  DEFAULT_SCALE_RELATIVE_TOLERANCE,
  DxfCadDocumentAdapter,
  exportMeasurementsJson,
  exportMeasurementsShareSummaryJson,
  exportMeasurementsXfdf,
  extractVisibleDxfSnapSegments,
  formatMeasurement,
  formatScaleValue,
  getMessages,
  type MeasurementItem,
  parseDxfDocument,
  resolveVisibleDxfEntities,
  scaleToPixelsPerMm,
  snapPointToSegments,
} from "../src/index.js";

describe("Phase 107-1 — #1117 coordinate/note-free measurement share summary", () => {
  const sampleItems: MeasurementItem[] = [
    {
      id: "secret-id-dist",
      pageIndex: 3,
      kind: "distance",
      points: [
        { x: 10, y: 20 },
        { x: 40, y: 60 },
      ],
      scale: { pixelsPerUnit: 10, unit: "mm" },
      label: "Private wall offset note",
      color: "#ef4444",
    },
    {
      id: "secret-id-perim",
      pageIndex: 4,
      kind: "perimeter",
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 50 },
      ],
      scale: { pixelsPerUnit: 10, unit: "cm" },
      label: "Confidential corridor path",
    },
    {
      id: "secret-id-area",
      pageIndex: 5,
      kind: "area",
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 50 },
        { x: 0, y: 50 },
      ],
      scale: { pixelsPerUnit: 10, unit: "m" },
      label: "Restricted zone floor area",
    },
  ];

  it("includes only kind, computed value, and unit (square unit for area) with exact keys", () => {
    const beforeSnapshot = structuredClone(sampleItems);
    const fullJsonBefore = exportMeasurementsJson(sampleItems);
    const fullXfdfBefore = exportMeasurementsXfdf(sampleItems);

    const json = exportMeasurementsShareSummaryJson(sampleItems, [
      "secret-id-dist",
      "secret-id-perim",
      "secret-id-area",
    ]);
    const parsed = JSON.parse(json) as { version: number; items: Record<string, unknown>[] };

    expect(Object.keys(parsed).sort()).toEqual(["items", "version"]);
    expect(parsed.version).toBe(1);
    expect(parsed.items).toHaveLength(3);

    for (const [idx, entry] of parsed.items.entries()) {
      expect(Object.keys(entry).sort()).toEqual(["kind", "unit", "value"]);
      const original = sampleItems[idx];
      expect(original).toBeDefined();
      if (!original) continue;
      expect(entry.kind).toBe(original.kind);
      expect(entry.value).toBe(computeMeasurementValue(original));
    }

    expect(parsed.items[0]).toEqual({ kind: "distance", value: 5, unit: "mm" });
    expect(parsed.items[1]).toEqual({ kind: "perimeter", value: 15, unit: "cm" });
    expect(parsed.items[2]).toEqual({ kind: "area", value: 50, unit: "m²" });

    // Ensure no coordinates, calibration metadata, notes/labels, IDs, colors, or page numbers leak.
    for (const forbidden of [
      "secret-id",
      "Private wall",
      "Confidential",
      "Restricted zone",
      "points",
      "pageIndex",
      "pixelsPerUnit",
      "scale",
      "label",
      "color",
      "#ef4444",
    ]) {
      expect(json).not.toContain(forbidden);
    }

    // Original records and full JSON/XFDF exports remain completely unchanged.
    expect(sampleItems).toEqual(beforeSnapshot);
    expect(exportMeasurementsJson(sampleItems)).toBe(fullJsonBefore);
    expect(exportMeasurementsXfdf(sampleItems)).toBe(fullXfdfBefore);
  });

  it("returns empty items list for empty selection or non-matching IDs", () => {
    expect(buildMeasurementShareSummary(sampleItems, [])).toEqual({ version: 1, items: [] });
    expect(buildMeasurementShareSummary(sampleItems, new Set())).toEqual({ version: 1, items: [] });
    expect(buildMeasurementShareSummary(sampleItems, ["missing-id"])).toEqual({
      version: 1,
      items: [],
    });
    expect(buildMeasurementShareSummary([])).toEqual({ version: 1, items: [] });
  });

  it("filters strictly to selected IDs only", () => {
    const summary = buildMeasurementShareSummary(sampleItems, ["secret-id-area"]);
    expect(summary.items).toEqual([{ kind: "area", value: 50, unit: "m²" }]);
  });
});

describe("Phase 107-1 — #1244 DXF visible-layer-only snap", () => {
  const twoIntersectingLayersDxf = [
    "0",
    "SECTION",
    "2",
    "ENTITIES",
    "0",
    "LINE",
    "8",
    "LAYER_A",
    "10",
    "0",
    "20",
    "50",
    "11",
    "100",
    "21",
    "50",
    "0",
    "LINE",
    "8",
    "LAYER_B",
    "10",
    "50",
    "20",
    "0",
    "11",
    "50",
    "21",
    "100",
    "0",
    "ENDSEC",
    "0",
    "EOF",
  ].join("\n");

  const hasTarget = (
    targets: { kind: string; x: number; y: number }[],
    kind: string,
    x: number,
    y: number,
  ) => targets.some((t) => t.kind === kind && Math.abs(t.x - x) < 1e-6 && Math.abs(t.y - y) < 1e-6);

  it("shares visible-layer filtering between rendering and snap candidates across toggles", async () => {
    const adapter = new DxfCadDocumentAdapter();
    await adapter.load(
      {
        bytes: new TextEncoder().encode(twoIntersectingLayersDxf),
        fileName: "two-layers.dxf",
        mimeType: "image/vnd.dxf",
      },
      {},
    );

    // Initial render: all layers visible (null) -> both lines + intersection (50, 50)
    expect(adapter.getVisibleLayers()).toBeNull();
    expect(adapter.getVisibleEntities()).toHaveLength(2);
    const allTargets = adapter.getSnapTargets();
    expect(hasTarget(allTargets, "endpoint", 0, 50)).toBe(true);
    expect(hasTarget(allTargets, "endpoint", 50, 0)).toBe(true);
    expect(hasTarget(allTargets, "midpoint", 50, 50)).toBe(true);
    expect(hasTarget(allTargets, "intersection", 50, 50)).toBe(true);

    // Toggle LAYER_B off -> LAYER_B endpoints/midpoint and intersection disappear
    adapter.setVisibleLayers(["LAYER_A"]);
    expect(adapter.getVisibleEntities()).toHaveLength(1);
    const onlyATargets = adapter.getSnapTargets();
    expect(hasTarget(onlyATargets, "endpoint", 0, 50)).toBe(true);
    expect(hasTarget(onlyATargets, "endpoint", 100, 50)).toBe(true);
    expect(hasTarget(onlyATargets, "midpoint", 50, 50)).toBe(true);
    expect(hasTarget(onlyATargets, "endpoint", 50, 0)).toBe(false);
    expect(hasTarget(onlyATargets, "endpoint", 50, 100)).toBe(false);
    expect(hasTarget(onlyATargets, "intersection", 50, 50)).toBe(false);

    // Snap at intersection now resolves to LAYER_A's midpoint instead of intersection
    const snapOnlyA = snapPointToSegments({ x: 51, y: 51 }, adapter.getSnapSegments(), {
      tolerancePx: 12,
    });
    expect(snapOnlyA?.kind).toBe("midpoint");

    // All hidden ([]) is distinct from all visible (null)
    adapter.setVisibleLayers([]);
    expect(adapter.getVisibleEntities()).toEqual([]);
    expect(adapter.getSnapSegments()).toEqual([]);
    expect(adapter.getSnapTargets()).toEqual([]);
    expect(
      snapPointToSegments({ x: 50, y: 50 }, adapter.getSnapSegments(), { tolerancePx: 12 }),
    ).toBeNull();

    // Restore both layers -> intersection and LAYER_B candidates return
    adapter.setVisibleLayers(["LAYER_A", "LAYER_B"]);
    const restored = adapter.getSnapTargets();
    expect(hasTarget(restored, "endpoint", 50, 0)).toBe(true);
    expect(hasTarget(restored, "intersection", 50, 50)).toBe(true);
    expect(
      snapPointToSegments({ x: 51, y: 51 }, adapter.getSnapSegments(), { tolerancePx: 12 })?.kind,
    ).toBe("intersection");

    // Reset to null (all visible) matches full document again
    adapter.setVisibleLayers(null);
    expect(adapter.getSnapTargets()).toEqual(allTargets);

    adapter.dispose();
  });

  it("exposes shared helper functions that distinguish null (all) from [] (none)", () => {
    const { entities } = parseDxfDocument(twoIntersectingLayersDxf);
    expect(resolveVisibleDxfEntities(entities, null)).toHaveLength(2);
    expect(resolveVisibleDxfEntities(entities, undefined)).toHaveLength(2);
    expect(resolveVisibleDxfEntities(entities, [])).toHaveLength(0);
    expect(resolveVisibleDxfEntities(entities, new Set())).toHaveLength(0);
    expect(extractVisibleDxfSnapSegments(entities, null)).toHaveLength(2);
    expect(extractVisibleDxfSnapSegments(entities, [])).toHaveLength(0);
    expect(collectVisibleDxfSnapTargets(entities, ["LAYER_B"]).length).toBeGreaterThan(0);
    expect(collectVisibleDxfSnapTargets(entities, [])).toEqual([]);
  });
});

describe("Phase 107-1 — #1245 reference scale mismatch detection", () => {
  const mixedItems: MeasurementItem[] = [
    {
      id: "d-mm",
      pageIndex: 0,
      kind: "distance",
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      scale: { pixelsPerUnit: 10, unit: "mm" },
    },
    {
      id: "d-cm-equiv",
      pageIndex: 0,
      kind: "distance",
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      scale: { pixelsPerUnit: 100, unit: "cm" }, // physically equal to 10 px/mm
    },
    {
      id: "d-in-equiv",
      pageIndex: 0,
      kind: "distance",
      points: [
        { x: 0, y: 0 },
        { x: 254, y: 0 },
      ],
      scale: { pixelsPerUnit: 254, unit: "in" }, // physically equal to 10 px/mm
    },
    {
      id: "a-mm-mismatch",
      pageIndex: 0,
      kind: "area",
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
        { x: 0, y: 100 },
      ],
      scale: { pixelsPerUnit: 5, unit: "mm" }, // 2x linear, 4x area mismatch vs 10 px/mm
    },
    {
      id: "d-px-incompat",
      pageIndex: 0,
      kind: "distance",
      points: [
        { x: 0, y: 0 },
        { x: 50, y: 0 },
      ],
      scale: { pixelsPerUnit: 10, unit: "px" },
    },
  ];

  it("distinguishes match, mismatch, and unset with ko/en notices without mutating originals", () => {
    const snapshot = structuredClone(mixedItems);
    const formattedBefore = mixedItems.map((m) => formatMeasurement(m));

    // Unset reference scale
    const unsetReport = compareMeasurementsToReferenceScale(mixedItems, null, { locale: "ko" });
    expect(unsetReport.unsetCount).toBe(5);
    expect(unsetReport.matchCount).toBe(0);
    expect(unsetReport.mismatchCount).toBe(0);
    expect(unsetReport.items[0]?.message).toBe(getMessages("ko").ui.measurementScaleUnsetNotice);

    // Reference set to 10 px/mm
    const refMm = { pixelsPerUnit: 10, unit: "mm" as const };
    const reportEn = compareMeasurementsToReferenceScale(mixedItems, refMm, { locale: "en" });
    expect(reportEn.matchCount).toBe(3);
    expect(reportEn.mismatchCount).toBe(2);
    expect(reportEn.unsetCount).toBe(0);

    expect(reportEn.items.find((i) => i.itemId === "d-mm")).toMatchObject({
      status: "match",
      unitDiffers: false,
      originalValue: 10,
      originalUnit: "mm",
    });
    expect(reportEn.items.find((i) => i.itemId === "d-cm-equiv")).toMatchObject({
      status: "match",
      unitDiffers: true,
      originalValue: 1,
      originalUnit: "cm",
    });
    expect(reportEn.items.find((i) => i.itemId === "d-in-equiv")).toMatchObject({
      status: "match",
      unitDiffers: true,
      originalValue: 1,
      originalUnit: "in",
    });
    const areaMismatch = reportEn.items.find((i) => i.itemId === "a-mm-mismatch");
    expect(areaMismatch).toMatchObject({
      status: "mismatch",
      reason: "scale-differs",
      originalValue: 400,
      originalUnit: "mm²",
      message: getMessages("en").ui.measurementScaleMismatchNotice,
    });
    expect(reportEn.items.find((i) => i.itemId === "d-px-incompat")).toMatchObject({
      status: "mismatch",
      reason: "incompatible-unit",
      unitDiffers: true,
      relativeDifference: null,
      message: getMessages("en").ui.measurementScaleIncompatibleUnitNotice,
    });

    // Change reference scale to 5 px/mm -> a-mm-mismatch becomes match, mm/cm/in become mismatch
    const reportKo = compareMeasurementsToReferenceScale(
      mixedItems,
      { pixelsPerUnit: 5, unit: "mm" },
      { locale: "ko" },
    );
    expect(reportKo.matchCount).toBe(1);
    expect(reportKo.mismatchCount).toBe(4);
    expect(reportKo.items.find((i) => i.itemId === "a-mm-mismatch")?.status).toBe("match");
    expect(reportKo.items.find((i) => i.itemId === "d-mm")?.message).toBe(
      getMessages("ko").ui.measurementScaleMismatchNotice,
    );

    // Originals and formatted values are never modified or recalculated
    expect(mixedItems).toEqual(snapshot);
    expect(mixedItems.map((m) => formatMeasurement(m))).toEqual(formattedBefore);
  });

  it("applies squared tolerance for area vs linear tolerance for distance", () => {
    const slightDiff = 10 * (1 + DEFAULT_SCALE_RELATIVE_TOLERANCE * 0.8); // ~0.008% linear, ~0.016% area
    const distItem: MeasurementItem = {
      id: "d-tol",
      pageIndex: 0,
      kind: "distance",
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      scale: { pixelsPerUnit: 10, unit: "mm" },
    };
    const areaItem: MeasurementItem = {
      id: "a-tol",
      pageIndex: 0,
      kind: "area",
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
        { x: 0, y: 100 },
      ],
      scale: { pixelsPerUnit: 10, unit: "mm" },
    };
    const ref = { pixelsPerUnit: slightDiff, unit: "mm" as const };
    expect(compareMeasurementToReferenceScale(distItem, ref).status).toBe("match");
    expect(compareMeasurementToReferenceScale(areaItem, ref).status).toBe("mismatch");
    expect(scaleToPixelsPerMm({ pixelsPerUnit: 10, unit: "px" })).toBeNull();
    expect(scaleToPixelsPerMm({ pixelsPerUnit: 3048, unit: "ft" })).toBeCloseTo(10);
  });
});

describe("Phase 107-1 — #1666 scale rounding & i18n messages", () => {
  it("rounds calibrated repeating decimals and strips trailing decimal zeros safely", () => {
    const calibrated = calibrateScaleFromReference({ x: 0, y: 0 }, { x: 100, y: 0 }, 30, "mm");
    expect(calibrated.pixelsPerUnit).toBeCloseTo(10 / 3, 12);
    expect(formatScaleValue(calibrated.pixelsPerUnit)).toBe("3.33");
    expect(formatScaleValue(calibrated.pixelsPerUnit, 3)).toBe("3.333");
    expect(formatScaleValue(10)).toBe("10");
    expect(formatScaleValue(1000)).toBe("1000");
    expect(formatScaleValue(2.5)).toBe("2.5");
    expect(formatScaleValue(2.501)).toBe("2.5");
    expect(formatScaleValue(0.00456)).toBe("0.00456");
    expect(formatScaleValue(0)).toBe("1");
    expect(formatScaleValue(Number.NaN)).toBe("1");
  });

  it("provides ko and en measurement overlay labels and scale labels", () => {
    expect(getMessages("ko").ui.measurementScaleLabel).toBe("축척");
    expect(getMessages("ko").ui.measurementOverlayLabel).toBe("측정 오버레이");
    expect(getMessages("en").ui.measurementScaleLabel).toBe("Scale");
    expect(getMessages("en").ui.measurementOverlayLabel).toBe("Measurement Overlay");
  });
});

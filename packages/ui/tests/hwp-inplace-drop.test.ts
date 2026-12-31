import type { HwpParagraphBox } from "@vellum-sdk/core";
import { describe, expect, it } from "vitest";
import {
  HWP_PARA_SPACING_PER_PT,
  mapHwpParaFormat,
} from "../../core/src/worker/hwp-edit-helpers.js";
import { computeDropTarget } from "../src/components/hwp-inplace-drop.js";

const SAMPLE_BOXES: HwpParagraphBox[] = [
  {
    pageIndex: 0,
    sectionIndex: 0,
    paraIndex: 0,
    x: 0.14,
    y: 0.1,
    width: 0.72,
    height: 0.04,
  },
  {
    pageIndex: 0,
    sectionIndex: 0,
    paraIndex: 1,
    x: 0.14,
    y: 0.18,
    width: 0.72,
    height: 0.04,
    spacingBeforePt: 12,
  },
];

describe("computeDropTarget", () => {
  it("returns index 0 on an empty page", () => {
    const target = computeDropTarget([], 0.25, 1122.5);
    expect(target.insertIndex).toBe(0);
    expect(target.spacingBeforePt).toBe(0);
    expect(target.guideY).toBeCloseTo(0.25, 4);
  });

  it("inserts before the first paragraph when dropped near the top", () => {
    const target = computeDropTarget(SAMPLE_BOXES, 0.05, 1122.5);
    expect(target.insertIndex).toBe(0);
    expect(target.spacingBeforePt).toBe(0);
    expect(target.guideY).toBeCloseTo(0.096, 4);
  });

  it("inserts between paragraph 1 and 2 at the gap midpoint", () => {
    const target = computeDropTarget(SAMPLE_BOXES, 0.15, 1122.5);
    expect(target.insertIndex).toBe(1);
    expect(target.spacingBeforePt).toBe(0);
    expect(target.guideY).toBeCloseTo(0.16, 4);
  });

  it("inserts directly below the last paragraph with 0 spacing when close", () => {
    const target = computeDropTarget(SAMPLE_BOXES, 0.222, 1122.5);
    expect(target.insertIndex).toBe(2);
    expect(target.spacingBeforePt).toBe(0);
    expect(target.guideY).toBeCloseTo(0.226, 4);
  });

  it("computes spacingBeforePt when dropped far below the last paragraph", () => {
    const target = computeDropTarget(SAMPLE_BOXES, 0.3, 1122.5);
    expect(target.insertIndex).toBe(2);
    expect(target.spacingBeforePt).toBeGreaterThan(0);
    // (0.30 - 0.22) * 1122.5 = 89.8px -> 67.35pt -> rounded to nearest 2pt = 68pt
    expect(target.spacingBeforePt).toBe(68);
    expect(target.guideY).toBeCloseTo(0.3, 4);
  });
});

describe("mapHwpParaFormat spacing", () => {
  it("converts spacingBeforePt and spacingAfterPt using 200 units per pt", () => {
    expect(HWP_PARA_SPACING_PER_PT).toBe(200);
    const mapped = mapHwpParaFormat({ spacingBeforePt: 10, spacingAfterPt: 12.5 });
    expect(mapped).toEqual({ spacingBefore: 2000, spacingAfter: 2500 });
  });

  it("clamps negative spacing values to 0", () => {
    const mapped = mapHwpParaFormat({ spacingBeforePt: -5, spacingAfterPt: -1 });
    expect(mapped).toEqual({ spacingBefore: 0, spacingAfter: 0 });
  });
});

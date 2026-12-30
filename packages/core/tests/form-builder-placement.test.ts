import { describe, expect, it } from "vitest";
import {
  type FormFieldDraft,
  findNextAvailableFieldRect,
  rectsOverlap,
} from "../src/form-builder.js";

describe("#4147 form builder placement dimensions", () => {
  const coveringPrimaryRows: FormFieldDraft = {
    id: "cover",
    pageIndex: 0,
    type: "text",
    name: "cover",
    rect: { left: 0, top: 0.1, width: 1, height: 0.9 },
  };

  it.each([
    { width: 0.004, height: 0.05 },
    { width: 0.125, height: 0.0375 },
    { width: 0.3, height: 0.05 },
  ])("keeps $width × $height in both search paths", (size) => {
    expect(findNextAvailableFieldRect([], size)).toEqual({ left: 0.1, top: 0.1, ...size });
    expect(findNextAvailableFieldRect([coveringPrimaryRows], size)).toEqual({
      left: 0.02,
      top: 0.02,
      ...size,
    });
  });

  it.each([NaN, Infinity, -Infinity, -0.01, 0, 1.01])(
    "rejects invalid dimensions (%s)",
    (value) => {
      expect(findNextAvailableFieldRect([], { width: value })).toBeNull();
      expect(findNextAvailableFieldRect([], { height: value })).toBeNull();
    },
  );

  it.each([
    { blockerLeft: 0.226, width: 0.125, expectedTop: 0.1 },
    { blockerLeft: 0.222, width: 0.124, expectedTop: 0.18 },
  ])("uses the actual width to decide whether the first slot fits", (testCase) => {
    const blocker: FormFieldDraft = {
      ...coveringPrimaryRows,
      rect: { left: testCase.blockerLeft, top: 0.1, width: 0.1, height: 0.05 },
    };
    expect(findNextAvailableFieldRect([blocker], { width: testCase.width })).toEqual({
      left: 0.1,
      top: testCase.expectedTop,
      width: testCase.width,
      height: 0.05,
    });
  });

  it.each([{ width: 0.9000005 }, { height: 0.9000005 }])(
    "falls back when the exact dimensions exceed the primary slot's page bounds",
    (size) => {
      expect(findNextAvailableFieldRect([], size)).toEqual({
        left: 0.02,
        top: 0.02,
        width: 0.3,
        height: 0.05,
        ...size,
      });
    },
  );
});

describe("#4148 form builder placement between grid slots", () => {
  const blocker = (id: string, rect: FormFieldDraft["rect"]): FormFieldDraft => ({
    id,
    pageIndex: 0,
    type: "text",
    name: id,
    rect,
  });

  it("fits between full-height columns regardless of blocker order", () => {
    const fields = [
      blocker("left", { left: 0, top: 0, width: 0.235, height: 1 }),
      blocker("right", { left: 0.545, top: 0, width: 0.455, height: 1 }),
    ];
    const rect = findNextAvailableFieldRect(fields);
    expect(rect).toEqual({ left: 0.235, top: 0, width: 0.3, height: 0.05 });
    if (!rect) throw new Error("Expected a free slot");
    expect(fields.some((field) => rectsOverlap(rect, field.rect))).toBe(false);
    expect(findNextAvailableFieldRect([...fields].reverse())).toEqual(rect);
  });

  it("finds a row between full-width obstacles using the requested height", () => {
    const fields = [
      blocker("top", { left: 0, top: 0, width: 1, height: 0.235 }),
      blocker("bottom", { left: 0, top: 0.537, width: 1, height: 0.463 }),
    ];
    expect(findNextAvailableFieldRect(fields, { width: 0.125, height: 0.3 })).toEqual({
      left: 0,
      top: 0.235,
      width: 0.125,
      height: 0.3,
    });
  });

  it("honors the page boundary when the full page is the only possible fit", () => {
    const rect = { left: 0, top: 0, width: 1, height: 1 };
    expect(findNextAvailableFieldRect([], rect)).toEqual(rect);
    expect(findNextAvailableFieldRect([blocker("covered", rect)], rect)).toBeNull();
  });

  it("returns null when the gap is too narrow for this field", () => {
    const fields = [
      blocker("left", { left: 0, top: 0, width: 0.235, height: 1 }),
      blocker("right", { left: 0.534, top: 0, width: 0.466, height: 1 }),
    ];
    expect(findNextAvailableFieldRect(fields)).toBeNull();
  });
});

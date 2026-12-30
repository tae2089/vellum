import { describe, expect, it } from "vitest";
import { type FormFieldDraft, findNextAvailableFieldRect } from "../src/form-builder.js";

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

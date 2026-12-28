import { describe, expect, it } from "vitest";
import { runBaseline } from "../../src/adapters/docx/docx-page/list-marker.js";
import type { PositionedRun } from "../../src/adapters/docx/docx-wrap.js";

const run = (style: object, extra: object = {}) =>
  ({ style: { fontSize: 20, ...style }, ...extra }) as unknown as PositionedRun;

describe("#2614 per-run baseline shift", () => {
  it("adds the shift after position and vertical alignment", () => {
    expect(runBaseline(run({}), 100)).toBe(100);
    expect(runBaseline(run({ vertAlign: "superscript", positionPt: 2 }), 100)).toBe(91);
    expect(runBaseline(run({ vertAlign: "subscript" }, { baselineShift: 3 }), 100)).toBe(107);
  });
});

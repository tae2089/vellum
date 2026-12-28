import { describe, expect, it } from "vitest";
import { renderExtendedShape } from "../../../ui/src/components/annotation-shapes.js";
import type { Annotation } from "../../src/annotation-types.js";

const stamp: Annotation = {
  id: "s",
  pageIndex: 0,
  rect: { x: 0.2, y: 0.1, width: 0.3, height: 0.05 },
  color: { r: 200, g: 0, b: 0, a: 255 },
  author: null,
  createdAt: null,
  kind: { type: "stamp", label: "APPROVED" },
};

/** Every value the template would write, styles included. */
function written(value: unknown): string {
  const nested = value as { values?: unknown[]; strings?: unknown } | null;
  if (Array.isArray(value)) return value.map(written).join(" ");
  if (nested?.values) return nested.values.map(written).join(" ");
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

describe("#2568 a stamp on a turned page", () => {
  it("keeps the size of its unturned box and turns about its centre", () => {
    const page = { width: 500, height: 600 };
    const style = written(renderExtendedShape(stamp, "", 90, () => {}, 2, page));
    expect(style).toContain("300px");
    expect(style).toContain("60px");
    expect(style).toContain("rotate(84deg)");
  });
});

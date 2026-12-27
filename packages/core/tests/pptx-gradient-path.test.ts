import { expect, test } from "vitest";
import { gradientPosition, parseGradientPath } from "../src/adapters/pptx/pptx-gradient-path.js";

test("PPTX path gradients respect off-center focus and elliptical distance #2450", () => {
  const { path } = parseGradientPath(
    '<a:path path="circle"><a:fillToRect l="25000" t="50%" r="75000" b="50000"/></a:path>',
  );
  if (!path) throw new Error("Missing path");
  expect(gradientPosition(path, 0.25, 0.5)).toBe(0);
  expect(gradientPosition(path, 0, 0.5)).toBe(1);
  expect(gradientPosition(path, 0.125, 0.25)).toBeCloseTo(Math.SQRT1_2);
  expect(gradientPosition({ ...path, kind: "rect" }, 0.125, 0.25)).toBe(0.5);
});

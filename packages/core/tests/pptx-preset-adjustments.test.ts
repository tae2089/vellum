import { expect, test } from "vitest";
import { presetAdjustments } from "../src/adapters/pptx/pptx-style-refs.js";

test("PPTX avLst supports explicit zero and ignores invalid guides #2447", () => {
  const xml =
    '<a:avLst><a:gd name="adj" fmla="val 0"/><a:gd name="adj1" fmla="val 80000"/><a:gd name="adj2" fmla="val x"/></a:avLst>';
  expect(presetAdjustments(xml)).toEqual({ adjustments: { adj: 0, adj1: 0.8 } });
});

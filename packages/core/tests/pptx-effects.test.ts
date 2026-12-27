import { expect, test } from "vitest";
import { hasUnsupportedEffects } from "../src/adapters/pptx/pptx-effects.js";

test.each(["outerShdw", "innerShdw", "glow", "reflection", "softEdge"])(
  "PPTX flags unsupported %s inside effect lists #2449",
  (effect) => {
    expect(hasUnsupportedEffects(`<a:effectLst><a:${effect}/></a:effectLst>`)).toBe(true);
    expect(hasUnsupportedEffects(`<!-- <a:effectLst><a:${effect}/></a:effectLst> -->`)).toBe(false);
    expect(hasUnsupportedEffects("<a:effectLst/>")).toBe(false);
  },
);

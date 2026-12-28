import { expect, test } from "vitest";
import { docxShadingTile } from "../../src/adapters/docx/docx-para/shading-pattern.js";

test("#2560 percentage shading tiles preserve the fraction of foreground", () => {
  const tile = docxShadingTile("pct25");
  expect(tile?.filter(Boolean)).toHaveLength(16);
  expect(docxShadingTile("pct75")?.filter(Boolean)).toHaveLength(48);
  expect(docxShadingTile("pct25")?.length).toBe(64);
});

test("#2560 stripes distinguish direction and unknown patterns do not shade", () => {
  expect(docxShadingTile("horzStripe")?.slice(0, 8)).toEqual(Array(8).fill(true));
  expect(docxShadingTile("vertStripe")?.slice(0, 8)).not.toEqual(Array(8).fill(true));
  expect(docxShadingTile("newPattern")).toBeUndefined();
});

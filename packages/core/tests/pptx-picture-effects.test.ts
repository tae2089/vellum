import { expect, test } from "vitest";
import { adjustPixels } from "../src/adapters/pptx/pptx-picture-effects.js";

test("PPTX picture duotone preserves transparency and interpolates endpoints #2452", () => {
  const data = new Uint8ClampedArray([0, 0, 0, 77, 255, 255, 255, 130]);
  adjustPixels(data, { kind: "duo", low: [12, 34, 56], high: [123, 234, 66] });
  expect([...data]).toEqual([12, 34, 56, 77, 123, 234, 66, 130]);
});

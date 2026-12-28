import { describe, expect, it } from "vitest";
import { parseBodyPr } from "../../src/adapters/pptx/pptx-text-styles.js";

describe("PPTX vertOverflow clip #2483", () => {
  it("is read from the body properties", () => {
    expect(parseBodyPr('<a:bodyPr vertOverflow="clip"/>').bodyText?.clip).toBe(true);
    expect(parseBodyPr('<a:bodyPr vertOverflow="overflow"/>').bodyText).toBeUndefined();
  });
});

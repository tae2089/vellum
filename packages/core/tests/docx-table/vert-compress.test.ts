import { describe, expect, it } from "vitest";
import { parseRunEffects } from "../../src/adapters/docx/docx-table/run-effects.js";

const layout = (attrs: string) => parseRunEffects(`<w:eastAsianLayout ${attrs}/>`).eastAsianLayout;

describe("DOCX vertCompress (#3370)", () => {
  it("is kept with upright characters", () => {
    expect(layout('w:vert="1" w:vertCompress="1"')).toEqual({ vert: true, vertCompress: true });
    expect(layout('w:vert="1" w:vertCompress="0"')).toEqual({ vert: true });
    expect(layout('w:vert="1"')).toEqual({ vert: true });
  });
});

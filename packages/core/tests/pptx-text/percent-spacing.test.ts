import { describe, expect, it } from "vitest";
import { parseParaSpacing } from "../../src/adapters/pptx/pptx-text/para-layout.js";

describe("PPTX spacing written as a percent string #2695", () => {
  it("reads 150% as one and a half", () => {
    const body =
      '<a:lnSpc><a:spcPct val="150%"/></a:lnSpc><a:spcBef><a:spcPct val="20000"/></a:spcBef>';
    expect(parseParaSpacing(body)).toEqual({
      lineSpacing: { pct: 1.5 },
      spaceBefore: { pct: 0.2 },
    });
  });
});

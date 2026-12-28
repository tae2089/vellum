import { describe, expect, it } from "vitest";
import { parseParaFlowFlags } from "../../src/adapters/docx/docx-style-props.js";

const frame = (attrs: string) => parseParaFlowFlags(`<w:framePr ${attrs}/>`).frame;

describe("DOCX frame alignment and automatic width (#2927)", () => {
  it("passes xAlign and yAlign on", () => {
    expect(frame('w:w="2400" w:xAlign="right" w:yAlign="bottom"')).toMatchObject({
      width: 120,
      xAlign: "right",
      yAlign: "bottom",
    });
    expect(frame('w:w="2400" w:xAlign="bogus"')).not.toHaveProperty("xAlign");
  });

  it("keeps a frame without a width, but not a drop cap", () => {
    expect(frame('w:hAnchor="page" w:x="7000"')).toMatchObject({ width: 0, x: 350 });
    expect(frame('w:dropCap="drop" w:lines="3"')).toBeUndefined();
  });
});

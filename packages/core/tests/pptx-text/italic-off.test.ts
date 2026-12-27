import { describe, expect, it } from "vitest";
import { parseShapeLstStyle } from "../../src/adapters/pptx/pptx-style-cache.js";
import {
  buildPptxTextStyleCascade,
  resolveInheritedLevelStyle,
} from "../../src/adapters/pptx/pptx-text-styles.js";

const theme = new Map<string, string>();
const master = `<p:txStyles><p:bodyStyle><a:lvl1pPr><a:defRPr b="1" i="1"/></a:lvl1pPr></p:bodyStyle></p:txStyles>`;
const layout = `<p:sp><p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:txBody><a:lstStyle><a:lvl1pPr><a:defRPr b="0" i="0"/></a:lvl1pPr></a:lstStyle></p:txBody></p:sp>`;

describe("PPTX inherited italic can be turned off #2780", () => {
  it("lets a layout placeholder cancel master italic", () => {
    const cascade = buildPptxTextStyleCascade("", master, layout, theme);
    const style = resolveInheritedLevelStyle(cascade, { type: "body", idx: "1" }, 0);
    expect(style).toMatchObject({ bold: false, italic: false });
  });

  it("lets a shape list style cancel master italic", () => {
    const cascade = buildPptxTextStyleCascade("", master, "", theme);
    const lst = '<a:lvl1pPr><a:defRPr i="0"/></a:lvl1pPr>';
    const style = resolveInheritedLevelStyle(
      cascade,
      { type: "body", idx: "1" },
      0,
      undefined,
      lst,
      theme,
    );
    expect(style).toMatchObject({ bold: true, italic: false });
    expect(parseShapeLstStyle(lst, theme).get(0)).toMatchObject({ italic: false });
  });
});

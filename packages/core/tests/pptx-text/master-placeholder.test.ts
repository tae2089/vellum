import { describe, expect, it } from "vitest";
import {
  buildPptxTextStyleCascade,
  resolveInheritedLevelStyle,
} from "../../src/adapters/pptx/pptx-text-styles.js";

const shape = (ph: string, bodyPr = "<a:bodyPr/>", lst = "") =>
  `<p:sp><p:nvSpPr><p:nvPr>${ph}</p:nvPr></p:nvSpPr><p:txBody>${bodyPr}<a:lstStyle>${lst}</a:lstStyle></p:txBody></p:sp>`;
const level = (attrs: string, rPr = "") => `<a:lvl1pPr ${attrs}><a:defRPr ${rPr}/></a:lvl1pPr>`;
const master = shape(
  '<p:ph type="body" idx="1"/>',
  '<a:bodyPr anchor="b" lIns="254000"/>',
  level('algn="ctr"', 'b="1" i="1"'),
);
const cascade = (layout: string) => buildPptxTextStyleCascade("", master, layout, new Map());

describe("PPTX master placeholder inheritance #2781", () => {
  it("passes list style and body properties through a bare layout placeholder", () => {
    const built = cascade(shape('<p:ph idx="1"/>'));
    expect(built.layoutByIdx.get("1")).toMatchObject({ anchor: "b", insets: { left: 20 } });
    expect(resolveInheritedLevelStyle(built, { type: null, idx: "1" }, 0)).toMatchObject({
      align: "center",
      bold: true,
      italic: true,
    });
  });

  it("lets the layout override what it states", () => {
    const built = cascade(
      shape('<p:ph type="body" idx="1"/>', '<a:bodyPr anchor="t"/>', level('algn="r"')),
    );
    expect(built.layoutByIdx.get("1")?.anchor).toBe("t");
    expect(resolveInheritedLevelStyle(built, { type: "body", idx: "1" }, 0)).toMatchObject({
      align: "right",
      bold: true,
    });
  });

  it("applies to a placeholder the layout does not have, but not to titles", () => {
    const built = cascade("");
    expect(resolveInheritedLevelStyle(built, { type: "body", idx: "7" }, 0).bold).toBe(true);
    expect(resolveInheritedLevelStyle(built, { type: "title", idx: null }, 0).bold).toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";
import { inheritInsets } from "../../src/adapters/pptx/pptx-text/placeholder-styles.js";
import {
  buildPptxTextStyleCascade,
  parseBodyPr,
} from "../../src/adapters/pptx/pptx-text-styles.js";

const shape = (bodyPr: string) =>
  `<p:sp><p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:txBody>${bodyPr}<a:lstStyle/></p:txBody></p:sp>`;
const insetsOf = (master: string, layout: string) =>
  buildPptxTextStyleCascade("", shape(master), shape(layout), new Map()).layoutByIdx.get("1")
    ?.insets;

describe("PPTX insets inherited side by side #3456", () => {
  it("replaces only the sides a layout writes", () => {
    expect(insetsOf('<a:bodyPr tIns="508000"/>', '<a:bodyPr lIns="254000"/>')).toEqual({
      left: 20,
      top: 40,
      right: 7.2,
      bottom: 3.6,
    });
  });

  it("gives a shape the same rule over its placeholder", () => {
    const own = parseBodyPr('<a:bodyPr rIns="127000"/>');
    expect(inheritInsets(own, { left: 20, top: 40, right: 7.2, bottom: 3.6 }).insets).toEqual({
      left: 20,
      top: 40,
      right: 10,
      bottom: 3.6,
    });
  });

  // One level alone is as before: its values over the usual defaults.
  it("keeps defaults for sides nobody writes", () => {
    expect(insetsOf("<a:bodyPr/>", '<a:bodyPr lIns="0"/>')).toEqual({
      left: 0,
      top: 3.6,
      right: 7.2,
      bottom: 3.6,
    });
    expect(insetsOf("<a:bodyPr/>", "<a:bodyPr/>")).toBeUndefined();
  });
});

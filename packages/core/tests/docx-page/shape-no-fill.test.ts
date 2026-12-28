import { describe, expect, it } from "vitest";
import { extractShapeFromRun } from "../../src/adapters/docx/docx-notes.js";

const color = (hex: string) => `<a:solidFill><a:srgbClr val="${hex}"/></a:solidFill>`;
const shape = (props: string) =>
  extractShapeFromRun(`<wps:wsp><wps:spPr>${props}</wps:spPr></wps:wsp>`);
const hidden = (tag: string, body: string) =>
  `<a:extLst><a:ext><a14:${tag}>${body}</a14:${tag}></a:ext></a:extLst>`;

describe("#2593 shapes without a fill", () => {
  it("never takes the outline color as the fill", () => {
    for (const props of [
      `<a:noFill/><a:ln>${color("FF0000")}</a:ln>`,
      `<a:ln>${color("FF0000")}</a:ln>`,
    ]) {
      expect(shape(props)?.fill).toBeUndefined();
      expect(shape(props)?.stroke).toBe("#ff0000");
    }
  });

  it("ignores the colors Office keeps in hiddenFill and hiddenLine extensions", () => {
    const filled = shape(`<a:noFill/>${hidden("hiddenFill", color("00AA00"))}`);
    expect(filled?.fill).toBeUndefined();
    const lined = shape(`<a:noFill/>${hidden("hiddenLine", `<a:ln>${color("00AA00")}</a:ln>`)}`);
    expect(lined?.stroke).toBeUndefined();
  });
});

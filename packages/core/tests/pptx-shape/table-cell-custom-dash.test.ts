import { expect, it } from "vitest";
import { parseTableBorder } from "../../src/adapters/pptx/pptx-table-paint.js";

const stroke = '<a:solidFill><a:srgbClr val="CC1133"/></a:solidFill>';
const border = (format: string, width = ' w="50800"') =>
  parseTableBorder(`<a:lnT${width}>${format}</a:lnT>`, "a:lnT", new Map());

it("#3376 shares custom dash pairs with shape outlines and leaves malformed pairs solid", () => {
  const dash = '<a:custDash><a:ds d="400000" sp="200000"/><a:ds d="125%" sp="75%"/></a:custDash>';
  expect(border(stroke + dash)).toEqual({
    color: "#cc1133",
    width: 4,
    dashStyle: [4, 2, 1.25, 0.75],
  });
  expect(border(`${stroke}<a:custDash><a:ds d="garbage" sp="75%"/></a:custDash>`)).toEqual({
    color: "#cc1133",
    width: 4,
  });
});

it("#3376 preserves the ordinary preset, explicit solid, and hidden cell borders", () => {
  expect(border(`${stroke}<a:prstDash val="dash"/>`)?.dashStyle).toBe("dash");
  expect(border('<a:prstDash val="solid"/>', "")).toMatchObject({
    dashStyle: "solid",
    width: 0.75,
  });
  expect(border("<a:noFill/>")).toBeNull();
});

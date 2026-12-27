import { expect, test } from "vitest";
import { resolveDrawingColor } from "../src/adapters/pptx/pptx-theme.js";

test("PPTX ordered hue rotation, saturation and complement #2453", () => {
  const color = (body: string) =>
    resolveDrawingColor(`<a:srgbClr val="FF0000">${body}</a:srgbClr>`, new Map());
  expect(color('<a:hueOff val="-7200000"/>')).toBe("#0000ff");
  expect(color('<a:hueOff val="7200000"/><a:comp/>')).toBe("#ff00ff");
  expect(color('<a:satMod val="20%"/><a:alpha val="50000"/>')).toBe("rgba(153, 102, 102, 0.5)");
  expect(color("<a:gray/><a:comp/>")).toBe(color("<a:gray/>"));
});

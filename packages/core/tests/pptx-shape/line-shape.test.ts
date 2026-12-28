import { expect, it } from "vitest";
import { buildConnectorPoints } from "../../src/adapters/pptx/pptx-connector.js";
import { walkShapeTree } from "../../src/adapters/pptx/pptx-shapes.js";
import { parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

it("#2663 treats straight line presets as open paths with dash, ends and flip metadata", () => {
  const shape = (kind: string, cy: number, extra = "", attrs = "") =>
    `<p:sp><p:spPr><a:xfrm ${attrs}><a:off x="508000" y="508000"/><a:ext cx="1524000" cy="${cy}"/></a:xfrm><a:prstGeom prst="${kind}"/><a:ln w="50800">${extra}</a:ln></p:spPr></p:sp>`;
  const paint = '<a:solidFill><a:srgbClr val="C00000"/></a:solidFill>';
  const doc =
    shape("line", 1016000, paint, 'flipV="1"') +
    shape("lineInv", 1016000, paint) +
    shape("line", 0, `${paint}<a:prstDash val="lgDashDot"/><a:tailEnd type="triangle"/>`) +
    shape("line", 0, "<a:noFill/>");
  const slide = walkShapeTree(doc, {
    rels: new Map(),
    chartMap: new Map(),
    theme: parseThemeColors(""),
    slideNumber: 1,
  });
  expect(slide.elements.map((el) => el.kind)).toEqual(["connector", "connector", "connector"]);
  const [plain, inverse, dash] = slide.connectors;
  expect(plain).toMatchObject({ flipV: true, width: 120, height: 80 });
  if (!inverse || !dash) throw new Error("Line geometry missing");
  expect(buildConnectorPoints(inverse)).toEqual([
    [40, 120],
    [160, 40],
  ]);
  expect(buildConnectorPoints(dash)).toEqual([
    [40, 40],
    [160, 40],
  ]);
  expect(dash).toMatchObject({ tailEnd: "triangle", dashStyle: "lgDashDot", strokeWidth: 4 });
});

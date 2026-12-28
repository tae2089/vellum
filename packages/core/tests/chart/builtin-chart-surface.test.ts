import { expect, test } from "vitest";
import { resolveChartTheme } from "../../src/adapters/office-chart/theme-fill.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";
import { renderOoxmlChartToCanvas } from "../../src/adapters/office-chart-render.js";

function colors(extra: string, plotPaint = "", style = 42) {
  const base = parseOoxmlChartXml(
    `<c:chartSpace><c:style val="${style}"/>${extra}<c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>Surface</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:barChart><c:ser><c:val><c:v>3</c:v></c:val></c:ser></c:barChart>${plotPaint}</c:plotArea></c:chart></c:chartSpace>`,
  );
  const chart = resolveChartTheme(
    base,
    new Map([
      ["dk1", "#101d38"],
      ["lt1", "#f6efe8"],
      ["accent1", "#9f210c"],
    ]),
  );
  const fills: string[] = [];
  const title: string[] = [];
  const ctx = {
    fillStyle: "",
    save() {},
    restore() {},
    beginPath() {},
    stroke() {},
    moveTo() {},
    lineTo() {},
    strokeRect() {},
    measureText: (t: string) => ({ width: t.length * 6 }),
    fillRect() {
      fills.push(this.fillStyle);
    },
    fillText(t: string) {
      if (t === "Surface") title.push(this.fillStyle);
    },
  };
  renderOoxmlChartToCanvas(ctx as unknown as CanvasRenderingContext2D, chart, {
    x: 0,
    y: 0,
    width: 400,
    height: 250,
  });
  return { background: fills[0], title: title[0], plot: fills.length > 2 ? fills[1] : undefined };
}

test("#3385 dark styles inherit the document dark background and readable title color", () => {
  expect(colors("")).toMatchObject({ background: "#101d38", title: "#f6efe8" });
});

test("#3751 applies a distinct style-35 plot background but honors explicit fill and no-fill", () => {
  const defaults = colors("", "", 35);
  expect(defaults.plot).toMatch(/^#[\da-f]{6}$/i);
  expect(defaults.plot).not.toBe(defaults.background);
  expect(
    colors("", '<c:spPr><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></c:spPr>', 35).plot,
  ).toBe("#9f210c");
  expect(colors("", "<c:spPr><a:noFill/></c:spPr>", 35).plot).toBeUndefined();
  expect(colors("", "", 2).plot).toBeUndefined();
});

test("#3385 explicit solid background and text take precedence over chart style", () => {
  const override =
    '<c:spPr><a:solidFill><a:srgbClr val="FFF1DD"/></a:solidFill></c:spPr><c:txPr><a:p><a:pPr><a:defRPr><a:solidFill><a:srgbClr val="441100"/></a:solidFill></a:defRPr></a:pPr></a:p></c:txPr>';
  expect(colors(override)).toMatchObject({ background: "#fff1dd", title: "#441100" });
});

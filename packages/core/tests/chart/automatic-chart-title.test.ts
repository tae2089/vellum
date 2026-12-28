import { expect, test } from "vitest";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

const series = "<c:ser><c:tx><c:v>Annual Revenue</c:v></c:tx><c:val><c:v>5</c:v></c:val></c:ser>";
const parse = (title: string, data = series) =>
  parseOoxmlChartXml(
    `<c:chart>${title}<c:plotArea><c:barChart>${data}</c:barChart></c:plotArea></c:chart>`,
  );

test("#2912 uses the single series name only for an enabled automatic title", () => {
  const placeholder = '<c:title><c:overlay val="0"/></c:title>';
  expect(parse(`${placeholder}<c:autoTitleDeleted val="0"/>`).title).toBe("Annual Revenue");
  expect(parse(`${placeholder}<c:autoTitleDeleted val="1"/>`).title).toBeUndefined();
  expect(parse(placeholder, series + series).title).toBeUndefined();
  expect(parse("").title).toBeUndefined();
});

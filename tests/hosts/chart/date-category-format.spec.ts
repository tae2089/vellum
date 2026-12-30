import { expect, test } from "@playwright/test";
import { chartSeries, openChart } from "./chart-fixture";

const cases = [
  { name: "elapsed hours", code: "[h]:mm", serials: [1.5, 2.25], labels: ["36:00", "54:00"] },
  {
    name: "1900 dates with a quoted semicolon",
    code: 'yyyy-mm-dd"; day"',
    serials: [60, 61],
    labels: ["1900-02-29; day", "1900-03-01; day"],
    date1904: false,
  },
  {
    name: "1904 dates with a quoted semicolon",
    code: 'yyyy-mm-dd"; day"',
    serials: [60, 61],
    labels: ["1904-03-01; day", "1904-03-02; day"],
    date1904: true,
  },
];

for (const { name, code, serials, labels, date1904 } of cases) {
  test(`renders ${name} on the category axis #4093`, async ({ page }) => {
    await page.addInitScript(() => {
      const original = CanvasRenderingContext2D.prototype.fillText;
      const painted = new Set<string>();
      CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
        painted.add(text);
        return original.call(this, text, x, y, maxWidth);
      };
      Object.assign(window, { chartDateLabels: painted });
    });
    const points = serials
      .map((serial, index) => `<c:pt idx="${index}"><c:v>${serial}</c:v></c:pt>`)
      .join("");
    const categories = `<c:cat><c:numLit><c:formatCode>${code}</c:formatCode>${points}</c:numLit></c:cat>`;
    const bars = chartSeries([4, 8], "2C70CC").replace(/<c:cat>.*?<\/c:cat>/s, categories);
    await openChart(
      page,
      `<c:barChart>${bars}</c:barChart>`,
      550,
      330,
      "",
      date1904 ? '<c:date1904 val="1"/>' : "",
    );
    await expect
      .poll(() =>
        page.evaluate(() => [
          ...(window as unknown as { chartDateLabels: Set<string> }).chartDateLabels,
        ]),
      )
      .toEqual(expect.arrayContaining(labels));
  });
}

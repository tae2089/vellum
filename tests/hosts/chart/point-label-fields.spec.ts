import { expect, type Page, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

async function draw(page: Page, runs: string) {
  const labels = `<c:dLbls><c:dLbl><c:idx val="1"/><c:tx><c:rich><a:p>${runs}</a:p></c:rich></c:tx><c:dLblPos val="inBase"/></c:dLbl></c:dLbls>`;
  const canvas = await openChart(
    page,
    `<c:barChart>${chartSeries([2, 5], "0075CC")}${labels}</c:barChart>`,
  );
  return canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    const data = ctx.getImageData(
      Math.round(359 * s),
      Math.round(300 * s),
      Math.round(115 * s),
      Math.round(15 * s),
    ).data;
    return Array.from(data)
      .filter((_, i) => i % 4 === 0)
      .map((v) => (v > 180 ? "#" : "."))
      .join("");
  });
}

test("#2515 displays the point's resolved category and value instead of rich-field placeholders", async ({
  page,
}, info) => {
  const text = (s: string) => `<a:r><a:t>${s}</a:t></a:r>`;
  const field = (type: string) => `<a:fld type="${type}"><a:t>[${type}]</a:t></a:fld>`;
  const literal = await draw(page, text("Bravo: 5"));
  const actual = await draw(page, field("CATEGORYNAME") + text(": ") + field("VALUE"));
  expect(literal).toContain("##");
  expect([...actual].filter((v, i) => v !== literal[i]).length).toBe(0);
  await captureSlide(page, info, 2515);
});

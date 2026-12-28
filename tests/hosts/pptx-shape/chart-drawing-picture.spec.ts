import { expect, test } from "@playwright/test";
import { chartSeries, openChart } from "../chart/chart-fixture";
import { pixels } from "./shape-fixture";

test("#3734 paints the picture embedded in the chart drawing's own relationships", async ({
  page,
}, info) => {
  const pictures = await page.evaluate(() =>
    ["#13b03b", "#d30022"].map((color) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 16;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("No canvas");
      context.fillStyle = color;
      context.fillRect(0, 0, 16, 16);
      return canvas.toDataURL().split(",")[1] ?? "";
    }),
  );
  const drawing =
    '<cdr:userShapes><cdr:relSizeAnchor><cdr:from><cdr:x>0.55</cdr:x><cdr:y>0.11</cdr:y></cdr:from><cdr:to><cdr:x>0.9</cdr:x><cdr:y>0.31</cdr:y></cdr:to><cdr:pic><cdr:blipFill><a:blip r:embed="picture"/></cdr:blipFill><cdr:spPr/></cdr:pic></cdr:relSizeAnchor></cdr:userShapes>';
  const rel = (id: string, type: string, target: string) =>
    `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
  const files = {
    "ppt/charts/_rels/chart1.xml.rels": Buffer.from(
      `<Relationships>${rel("drawing", "chartUserShapes", "../drawings/drawing1.xml")}${rel("picture", "image", "../media/decoy.png")}</Relationships>`,
    ),
    "ppt/drawings/drawing1.xml": Buffer.from(drawing),
    "ppt/drawings/_rels/drawing1.xml.rels": Buffer.from(
      `<Relationships>${rel("picture", "image", "../media/actual.png")}</Relationships>`,
    ),
    "ppt/media/actual.png": Buffer.from(pictures[0] ?? "", "base64"),
    "ppt/media/decoy.png": Buffer.from(pictures[1] ?? "", "base64"),
  };
  const canvas = await openChart(
    page,
    `<c:barChart><c:barDir val="col"/>${chartSeries([4, 7], "4A66B0")}</c:barChart>`,
    500,
    300,
    "",
    '<c:userShapes r:id="drawing"/>',
    files,
  );
  expect(
    await canvas.evaluate(pixels, [
      [360, 101],
      [440, 115],
    ]),
  ).toEqual([
    [19, 176, 59, 255],
    [19, 176, 59, 255],
  ]);
  if (process.env.VELLUM_EVIDENCE && info.project.name === "wc") {
    await page.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/3734-pptx.png` });
  }
});

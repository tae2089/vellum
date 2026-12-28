import { expect, it } from "vitest";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { parsePptxArchive } from "../../src/adapters/pptx/pptx-parser.js";

const picture =
  '<cdr:relSizeAnchor><cdr:from><cdr:x>0.2</cdr:x><cdr:y>0.1</cdr:y></cdr:from><cdr:to><cdr:x>0.4</cdr:x><cdr:y>0.3</cdr:y></cdr:to><cdr:pic><cdr:blipFill><a:blip r:embed="image"/></cdr:blipFill><cdr:spPr/></cdr:pic></cdr:relSizeAnchor>';
const rel = (id: string, type: string, target: string, mode = "") =>
  `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}" ${mode}/>`;
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl7k0UAAAAASUVORK5CYII=",
  "base64",
);
function withChart(type = "image", mode = "") {
  const files = {
    "ppt/presentation.xml":
      '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="slide"/></p:sldIdLst></p:presentation>',
    "ppt/_rels/presentation.xml.rels": `<Relationships>${rel("slide", "slide", "slides/slide1.xml")}</Relationships>`,
    "ppt/slides/slide1.xml":
      '<p:sld><p:cSld><p:spTree><p:graphicFrame><p:xfrm><a:off x="508000" y="508000"/><a:ext cx="3810000" cy="2540000"/></p:xfrm><a:graphic><a:graphicData><c:chart r:id="chart"/></a:graphicData></a:graphic></p:graphicFrame></p:spTree></p:cSld></p:sld>',
    "ppt/slides/_rels/slide1.xml.rels": `<Relationships>${rel("chart", "chart", "../charts/chart1.xml")}</Relationships>`,
    "ppt/charts/chart1.xml":
      '<c:chartSpace><c:userShapes r:id="drawing"/><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:val><c:numLit><c:pt idx="0"><c:v>4</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>',
    "ppt/charts/_rels/chart1.xml.rels": `<Relationships>${rel("drawing", "chartUserShapes", "../drawings/drawing1.xml")}${rel("image", "image", "../media/decoy.png")}</Relationships>`,
    "ppt/drawings/drawing1.xml": `<cdr:userShapes>${picture}</cdr:userShapes>`,
    "ppt/drawings/_rels/drawing1.xml.rels": `<Relationships>${rel("image", type, "../media/picture.png", mode)}</Relationships>`,
  };
  return buildStoredZip([
    ...Object.entries(files).map(([name, data]) => ({
      name,
      data: new TextEncoder().encode(data),
    })),
    { name: "ppt/media/picture.png", data: png },
    { name: "ppt/media/decoy.png", data: png },
  ]);
}

it("#3734 the referenced chart picture reaches the ordinary PPTX media store", async () => {
  const parsed = await parsePptxArchive(withChart(), "chart.pptx");
  expect(parsed.slides[0]?.charts).toHaveLength(1);
  expect(parsed.media.get("ppt/media/picture.png")).toEqual(new Uint8Array(png));
  expect(parsed.media.has("ppt/media/decoy.png")).toBe(false);
});

it("#3734 ignores external or non-image drawing relationships", async () => {
  for (const doc of [withChart("image", 'TargetMode="External"'), withChart("audio")]) {
    const parsed = await parsePptxArchive(doc, "chart.pptx");
    expect(parsed.media.has("ppt/media/picture.png")).toBe(false);
    expect(parsed.slides[0]?.charts?.[0]?.chart.omittedFeatures).toContain("user shapes");
  }
});

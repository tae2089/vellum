import { expect, it } from "vitest";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { createZipReadBudget, listZipEntries } from "../../src/adapters/office-zip.js";
import { loadPptxCharts } from "../../src/adapters/pptx/pptx-parser-media.js";

const chart = (ref: string) =>
  `<c:chartSpace><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:order val="0"/><c:val><c:numLit><c:ptCount val="1"/><c:pt idx="0"><c:v>4</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart></c:plotArea></c:chart>${ref}</c:chartSpace>`;
const drawing = (text: string) =>
  `<cdr:userShapes><cdr:relSizeAnchor><cdr:from><cdr:x>0.1</cdr:x><cdr:y>0.1</cdr:y></cdr:from><cdr:to><cdr:x>0.4</cdr:x><cdr:y>0.4</cdr:y></cdr:to><cdr:sp><cdr:spPr><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="FFFF00"/></a:solidFill></cdr:spPr><cdr:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></cdr:txBody></cdr:sp></cdr:relSizeAnchor></cdr:userShapes>`;
const relationship = (id: string, target: string, mode = "") =>
  `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chartUserShapes" Target="${target}" ${mode}/>`;

async function load(ref: string, relations: string) {
  const bytes = buildStoredZip(
    Object.entries({
      "ppt/charts/chart1.xml": chart(ref),
      "ppt/charts/_rels/chart1.xml.rels": `<Relationships>${relations}</Relationships>`,
      "ppt/drawings/drawing1.xml": drawing("Other"),
      "ppt/drawings/drawing2.xml": drawing("Target"),
    }).map(([name, value]) => ({ name, data: new TextEncoder().encode(value) })),
  );
  return (await loadPptxCharts(listZipEntries(bytes), bytes, createZipReadBudget())).chartMap.get(
    "ppt/charts/chart1.xml",
  );
}

it("#3393 reads the matching chart relationship, not a different chartDrawing", async () => {
  const parsed = await load(
    '<c:userShapes r:id="match"/>',
    relationship("other", "../drawings/drawing1.xml") +
      relationship("match", "../drawings/drawing2.xml"),
  );
  expect(parsed?.series).toHaveLength(1);
  expect(parsed?.extras?.userShapes).toEqual([
    expect.objectContaining({ lines: [expect.objectContaining({ text: "Target" })] }),
  ]);
  expect(parsed?.omittedFeatures ?? []).not.toContain("user shapes");
});

it("#3393 leaves ordinary charts and unresolved or external drawing links alone", async () => {
  const ordinary = await load("", relationship("match", "../drawings/drawing2.xml"));
  const missing = await load(
    '<c:userShapes r:id="match"/>',
    relationship("other", "../drawings/drawing2.xml"),
  );
  const external = await load(
    '<c:userShapes r:id="match"/>',
    relationship("match", "/ppt/drawings/drawing2.xml", 'TargetMode="External"'),
  );
  for (const parsed of [ordinary, missing, external]) {
    expect(parsed?.series).toHaveLength(1);
    expect(parsed?.extras?.userShapes).toBeUndefined();
  }
  expect(missing?.omittedFeatures).toContain("user shapes");
});

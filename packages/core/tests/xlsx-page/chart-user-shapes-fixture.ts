import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import {
  listZipEntries,
  readZipEntryBytes,
  readZipEntryText,
} from "../../src/adapters/office-zip.js";
import { officeXmlFixture } from "./office-xml-fixture.js";

export const chartShapeLabel = "검토 지점";
const ns = "http://schemas.openxmlformats.org";
const drawing = `<ann:userShapes xmlns:ann="${ns}/drawingml/2006/chartDrawing" xmlns:a="${ns}/drawingml/2006/main"><ann:relSizeAnchor><ann:from><ann:x>0.63</ann:x><ann:y>0.68</ann:y></ann:from><ann:to><ann:x>0.91</ann:x><ann:y>0.86</ann:y></ann:to><ann:sp><ann:spPr><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="FDE047"/></a:solidFill></ann:spPr><ann:txBody><a:p><a:pPr algn="ctr"/><a:r><a:t>${chartShapeLabel}</a:t></a:r></a:p></ann:txBody></ann:sp></ann:relSizeAnchor></ann:userShapes>`;

export async function chartUserShapesWorkbook(includeDrawing = true) {
  const chartPath = "xl/charts/chart1.xml";
  const bytes = officeXmlFixture("xlsx", "plain");
  const enc = new TextEncoder();
  const entries = await Promise.all(
    listZipEntries(bytes).map(async (entry) => ({
      name: entry.name,
      data:
        entry.name === chartPath
          ? enc.encode(
              (await readZipEntryText(bytes, entry)).replace(
                "</c:chartSpace>",
                `<c:userShapes xmlns:r="${ns}/officeDocument/2006/relationships" r:id="user"/></c:chartSpace>`,
              ),
            )
          : await readZipEntryBytes(bytes, entry),
    })),
  );
  entries.push({
    name: "xl/charts/_rels/chart1.xml.rels",
    data: enc.encode(
      `<Relationships><Relationship Id="user" Type="${ns}/officeDocument/2006/relationships/chartUserShapes" Target="../drawings/chartDrawing1.xml"/></Relationships>`,
    ),
  });
  if (includeDrawing)
    entries.push({ name: "xl/drawings/chartDrawing1.xml", data: enc.encode(drawing) });
  return buildStoredZip(entries);
}

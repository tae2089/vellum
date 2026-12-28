import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { listZipEntries, readZipEntryBytes } from "../../src/adapters/office-zip.js";
import { chartUserShapesWorkbook } from "./chart-user-shapes-fixture.js";

const relBase = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const logo =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFklEQVR4nGNQSlsFR2ef/YQjhqElAQAoiXvBaaEv0wAAAABJRU5ErkJggg==";
const picture = `<ann:relSizeAnchor xmlns:r="${relBase}"><ann:from><ann:x>0.60</ann:x><ann:y>0.26</ann:y></ann:from><ann:to><ann:x>0.86</ann:x><ann:y>0.45</ann:y></ann:to><ann:pic><ann:blipFill><a:blip r:embed="badge"/></ann:blipFill><ann:spPr/></ann:pic></ann:relSizeAnchor>`;

export async function chartUserPictureWorkbook(
  mode: "linked" | "missing" | "external" | "corrupt" = "linked",
) {
  const bytes = await chartUserShapesWorkbook();
  const encoder = new TextEncoder();
  const entries = await Promise.all(
    listZipEntries(bytes).map(async (part) => ({
      name: part.name,
      data:
        part.name === "xl/drawings/chartDrawing1.xml"
          ? encoder.encode(
              new TextDecoder()
                .decode(await readZipEntryBytes(bytes, part))
                .replace("</ann:userShapes>", `${picture}</ann:userShapes>`),
            )
          : await readZipEntryBytes(bytes, part),
    })),
  );
  if (mode !== "missing") {
    const target =
      mode === "external"
        ? 'TargetMode="External" Target="xl/media/chart-badge.png"'
        : 'Target="../media/Chart-Badge.png"';
    entries.push({
      name: "xl/drawings/_rels/chartDrawing1.xml.rels",
      data: encoder.encode(
        `<Relationships><Relationship Id="badge" Type="${relBase}/image" ${target}/></Relationships>`,
      ),
    });
  }
  entries.push({
    name: "xl/media/chart-badge.png",
    data:
      mode === "corrupt"
        ? encoder.encode("corrupt image")
        : Uint8Array.from(atob(logo), (ch) => ch.charCodeAt(0)),
  });
  return buildStoredZip(entries);
}

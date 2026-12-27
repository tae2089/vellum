import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";

export function officeSpread(ext: "xlsx" | "docx" | "pptx") {
  const ids = [1, 2, 3, 4, 5];
  const files: Record<string, string> = {};
  if (ext === "pptx") {
    files["ppt/presentation.xml"] =
      `<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst>${ids.map((i) => `<p:sldId id="${255 + i}" r:id="r${i}"/>`).join("")}</p:sldIdLst></p:presentation>`;
    files["ppt/_rels/presentation.xml.rels"] =
      `<Relationships>${ids.map((i) => `<Relationship Id="r${i}" Target="slides/slide${i}.xml"/>`).join("")}</Relationships>`;
    for (const i of ids)
      files[`ppt/slides/slide${i}.xml`] = `<p:sld><p:cSld><p:spTree><p:sp>
      <p:spPr><a:xfrm><a:off x="508000" y="508000"/><a:ext cx="8128000" cy="1905000"/></a:xfrm></p:spPr>
      <p:txBody><a:p><a:r><a:rPr sz="6500"/><a:t>Slide ${i}</a:t></a:r></a:p></p:txBody>
    </p:sp></p:spTree></p:cSld></p:sld>`;
  } else if (ext === "xlsx") {
    files["xl/workbook.xml"] =
      `<workbook><sheets>${ids.map((i) => `<sheet name="Sheet ${i}" sheetId="${i}" r:id="r${i}"/>`).join("")}</sheets></workbook>`;
    files["xl/_rels/workbook.xml.rels"] =
      `<Relationships>${ids.map((i) => `<Relationship Id="r${i}" Target="worksheets/sheet${i}.xml"/>`).join("")}</Relationships>`;
    for (const i of ids)
      files[`xl/worksheets/sheet${i}.xml`] =
        `<worksheet><sheetData><row r="1"><c r="A1"><v>${i}</v></c></row></sheetData></worksheet>`;
  } else {
    files["word/document.xml"] =
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
      ${ids.map((i) => `<w:p>${i > 1 ? "<w:pPr><w:pageBreakBefore/></w:pPr>" : ""}<w:r><w:t>Page ${i}</w:t></w:r></w:p>`).join("")}
      <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
    </w:body></w:document>`;
  }
  return {
    name: `facing.${ext}`,
    mimeType: "application/octet-stream",
    buffer: Buffer.from(
      buildStoredZip(
        Object.entries(files).map(([name, body]) => ({
          name,
          data: new TextEncoder().encode(body),
        })),
      ),
    ),
  };
}

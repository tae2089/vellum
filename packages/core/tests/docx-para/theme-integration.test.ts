import { expect, test } from "vitest";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

const theme =
  '<a:theme><a:themeElements><a:clrScheme><a:accent1><a:srgbClr val="C12749"/></a:accent1><a:accent2><a:srgbClr val="BADFFF"/></a:accent2></a:clrScheme><a:fontScheme><a:majorFont><a:latin typeface="Courier New"/></a:majorFont><a:minorFont><a:latin typeface="Times New Roman"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>';

test("#2474 #2754 resolves explicit and inherited DOCX theme references", async () => {
  const doc =
    '<w:document><w:body><w:p><w:pPr><w:pStyle w:val="Theme"/></w:pPr><w:r><w:t>Styled</w:t></w:r><w:r><w:rPr><w:rFonts w:ascii="Arial" w:asciiTheme="majorHAnsi"/><w:shd w:val="clear" w:themeFill="accent2"/></w:rPr><w:t>Direct</w:t></w:r></w:p></w:body></w:document>';
  const styles =
    '<w:styles><w:style w:type="paragraph" w:styleId="Theme"><w:rPr><w:color w:themeColor="accent1"/><w:rFonts w:hAnsiTheme="minorHAnsi"/></w:rPr></w:style></w:styles>';
  const files = {
    "word/document.xml": doc,
    "word/styles.xml": styles,
    "word/theme/theme1.xml": theme,
  };
  const encode = new TextEncoder();
  const zip = buildStoredZip(
    Object.entries(files).map(([name, value]) => ({ name, data: encode.encode(value) })),
  );
  const block = (await parseDocxArchive(zip, "theme.docx")).blocks[0];
  const runs = block?.kind === "paragraph" ? block.runs : [];
  expect(runs[0]?.style).toMatchObject({ fontFamily: "Times New Roman", color: "#c12749" });
  expect(runs[1]?.style).toMatchObject({
    fontFamily: "Courier New",
    color: "#c12749",
    shading: "#badfff",
  });
});

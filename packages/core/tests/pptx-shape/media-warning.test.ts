import { expect, it } from "vitest";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { parsePptxArchive } from "../../src/adapters/pptx/pptx-parser.js";
import { documentWarnings } from "../../src/document-warnings.js";

it("#2831 reports unsupported media once even with video and audio declarations", async () => {
  const files = {
    "ppt/presentation.xml":
      '<p:presentation><p:sldIdLst><p:sldId r:id="r1"/></p:sldIdLst></p:presentation>',
    "ppt/_rels/presentation.xml.rels":
      '<Relationships><Relationship Id="r1" Target="slides/slide1.xml"/></Relationships>',
    "ppt/slides/slide1.xml":
      '<p:sld><p:cSld><p:spTree><p:pic><p:nvPicPr><p:nvPr><a:videoFile r:link="v"/></p:nvPr></p:nvPicPr></p:pic><p:pic><p:nvPicPr><p:nvPr><a:audioFile r:link="a"/></p:nvPr></p:nvPicPr></p:pic></p:spTree></p:cSld></p:sld>',
  };
  const bytes = buildStoredZip(
    Object.entries(files).map(([name, content]) => ({
      name,
      data: new TextEncoder().encode(content),
    })),
  );
  const document = await parsePptxArchive(bytes, "playback.pptx");
  expect(
    document.warnings?.filter((message) => message === documentWarnings.pptxUnsupportedMedia),
  ).toHaveLength(1);
  expect(document.slides).toHaveLength(1);
});

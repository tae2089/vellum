import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";

export const commentsPath = "ppt/comments/comment1.xml";
const relationshipType = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
export const commentsRelationship = `<Relationships><Relationship Id="comments" Type="${relationshipType}/comments" Target="../comments/comment1.xml"/></Relationships>`;

export function commentsXml(count: number, trailingComments = ""): string {
  const positionless = Array.from(
    { length: count },
    (_, index) =>
      `<p:cm authorId="0" idx="${index + 1}"><p:text>Review note ${index + 1}</p:text></p:cm>`,
  );
  return `<p:cmLst>${positionless.join("")}${trailingComments}</p:cmLst>`;
}

export function positionlessCommentDeck(xml: string): Uint8Array {
  const parts = {
    "ppt/presentation.xml":
      '<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst></p:presentation>',
    "ppt/_rels/presentation.xml.rels": `<Relationships><Relationship Id="r1" Target="slides/slide1.xml"/><Relationship Id="authors" Type="${relationshipType}/commentAuthors" Target="commentAuthors.xml"/></Relationships>`,
    "ppt/commentAuthors.xml":
      '<p:cmAuthorLst><p:cmAuthor id="0" name="Alex Kim" initials="AK" clrIdx="0"/></p:cmAuthorLst>',
    "ppt/slides/slide1.xml":
      '<p:sld><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="609600" y="609600"/><a:ext cx="7500000" cy="1300000"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:rPr sz="3000"/><a:t>Slide review</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
    "ppt/slides/_rels/slide1.xml.rels": commentsRelationship,
    [commentsPath]: xml,
  };
  return buildStoredZip(
    Object.entries(parts).map(([name, body]) => ({ name, data: new TextEncoder().encode(body) })),
  );
}

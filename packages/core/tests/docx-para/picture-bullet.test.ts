import { expect, test } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { documentWarnings } from "../../src/document-warnings.js";

const row = (id: number, text: string) =>
  `<w:p><w:pPr><w:numPr><w:numId w:val="${id}"/></w:numPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const level = (id: number, pic: string) =>
  `<w:abstractNum w:abstractNumId="${id}"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/>${pic}<w:pPr><w:ind w:left="600" w:hanging="600"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="${id}"><w:abstractNumId w:val="${id}"/></w:num>`;
const picture = (id: number, rid: string) =>
  `<w:numPicBullet w:numPicBulletId="${id}"><w:pict><v:shape style="width:14pt;height:12pt"><v:imagedata r:id="${rid}"/></v:shape></w:pict></w:numPicBullet>`;
const png = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
    "base64",
  ),
);

test("#3366 #3728 embeds picture bullets and reserves a styled fallback for decoding failures", async () => {
  const xml = `<w:document><w:body>${row(1, "Image")}${row(2, "Missing one")}${row(2, "Missing two")}${row(3, "Regular")}</w:body></w:document>`;
  const numbering = `<w:numbering>${picture(9, "rBullet")}${picture(10, "rMissing")}${level(1, '<w:lvlPicBulletId w:val="9"/>')}${level(2, '<w:lvlPicBulletId w:val="10"/>')}${level(3, "")}</w:numbering>`;
  const rels = `<Relationships><Relationship Id="rBullet" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/bullet.png"/><Relationship Id="rMissing" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/missing.png"/></Relationships>`;
  const enc = new TextEncoder();
  const archive = buildStoredZip([
    { name: "word/document.xml", data: enc.encode(xml) },
    { name: "word/numbering.xml", data: enc.encode(numbering) },
    { name: "word/_rels/numbering.xml.rels", data: enc.encode(rels) },
    { name: "word/media/bullet.png", data: png },
  ]);
  const parsed = await parseDocxArchive(archive, "picture-bullets.docx");
  const page = layoutDocxDocument(parsed).pages[0];
  expect(page?.images).toHaveLength(1);
  expect(page?.images[0]).toMatchObject({
    mediaPath: "word/media/bullet.png",
    width: 14,
    height: 12,
  });
  expect(page?.images[0]).toMatchObject({
    pictureBulletFallback: { color: "#111827", fontSize: 10 },
  });
  expect(page?.images[0]?.x).toBeLessThan(page?.lines[0]?.x ?? 0);
  expect(page?.lines.map(({ listMarker }) => listMarker)).toEqual([undefined, "•", "•", "•"]);
  expect(page?.spans.map(({ text }) => text)).toEqual([
    "Image",
    "Missing one",
    "Missing two",
    "Regular",
  ]);
  expect(
    parsed.warnings?.filter((warning) => warning === documentWarnings.docxPictureBullet),
  ).toHaveLength(1);
});

import type { Page } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";
export async function drawingDocument(p: Page, body: string, rels = "") {
  const bytes = await p.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 80;
    c.height = 80;
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing canvas");
    ["#ff0000", "#00ff00", "#0000ff", "#ffff00"].forEach((color, i) => {
      ctx.fillStyle = color;
      ctx.fillRect((i % 2) * 40, Math.floor(i / 2) * 40, 40, 40);
    });
    return c.toDataURL().split(",")[1];
  });
  const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`;
  const relationships = `<Relationships><Relationship Id="img" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/img.png"/>${rels}</Relationships>`;
  const buffer = Buffer.from(
    buildStoredZip([
      { name: "word/document.xml", data: new TextEncoder().encode(xml) },
      { name: "word/_rels/document.xml.rels", data: new TextEncoder().encode(relationships) },
      { name: "word/media/img.png", data: Buffer.from(bytes, "base64") },
    ]),
  );
  return {
    name: "drawing.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer,
  };
}
export function inlineDrawing(content: string, docPr = "", w = 54, h = 54) {
  return `<w:drawing><wp:inline><wp:extent cx="${w * 12700}" cy="${h * 12700}"/><wp:docPr id="1" name="Fixture">${docPr}</wp:docPr><a:graphic><a:graphicData>${content}</a:graphicData></a:graphic></wp:inline></w:drawing>`;
}
export function picture(props = "", crop = "", effect = "") {
  return `<pic:pic><pic:blipFill><a:blip r:embed="img">${effect}</a:blip>${crop}</pic:blipFill><pic:spPr>${props}</pic:spPr></pic:pic>`;
}

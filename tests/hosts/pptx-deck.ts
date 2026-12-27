import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";

export function numberedDeck() {
  const ids = [1, 2, 3, 4, 5];
  const files: Record<string, string> = {
    "ppt/presentation.xml": `<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst>${ids.map((i) => `<p:sldId id="${255 + i}" r:id="r${i}"/>`).join("")}</p:sldIdLst></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": `<Relationships>${ids.map((i) => `<Relationship Id="r${i}" Target="slides/slide${i}.xml"/>`).join("")}</Relationships>`,
  };
  for (const i of ids)
    files[`ppt/slides/slide${i}.xml`] = `<p:sld><p:cSld><p:spTree><p:sp>
    <p:spPr><a:xfrm><a:off x="508000" y="508000"/><a:ext cx="8128000" cy="1905000"/></a:xfrm></p:spPr>
    <p:txBody><a:p><a:r><a:rPr sz="6500"/><a:t>슬라이드 ${i} 제목</a:t></a:r></a:p></p:txBody>
    </p:sp></p:spTree></p:cSld></p:sld>`;
  return {
    name: "multi-slide-office.pptx",
    mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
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

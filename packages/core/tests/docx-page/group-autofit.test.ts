import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

const emu = (pt: number) => pt * 12700;
const text = (value: string) => `<w:p><w:r><w:t>${value}</w:t></w:r></w:p>`;
const paragraphs = Array.from({ length: 6 }, (_, i) => text(`g${i}`)).join("");
const table = `<w:tbl><w:tblGrid><w:gridCol w:w="1500"/></w:tblGrid>${Array.from({ length: 6 }, (_, i) => `<w:tr><w:tc>${text(`r${i}`)}</w:tc></w:tr>`).join("")}</w:tbl>`;
const xfrm = (x: number, extra = "", w = 100) =>
  `<a:xfrm><a:off x="${emu(x)}" y="0"/><a:ext cx="${emu(w)}" cy="${emu(30)}"/>${extra}</a:xfrm>`;

async function lay(content: string) {
  const fill = '<a:solidFill><a:srgbClr val="FFFF00"/></a:solidFill>';
  const box = `<wps:wsp><wps:spPr>${xfrm(0)}${fill}</wps:spPr><wps:txbx><w:txbxContent>${content}</w:txbxContent></wps:txbx><wps:bodyPr><a:spAutoFit/></wps:bodyPr></wps:wsp>`;
  const plain = `<wps:wsp><wps:spPr>${xfrm(150, "", 50)}</wps:spPr></wps:wsp>`;
  const child = `<a:chOff x="0" y="0"/><a:chExt cx="${emu(200)}" cy="${emu(30)}"/>`;
  const drawing = `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="${emu(200)}" cy="${emu(30)}"/><a:graphic><a:graphicData><wpg:wgp><wpg:grpSpPr>${xfrm(0, child, 200)}</wpg:grpSpPr>${box}${plain}</wpg:wgp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${drawing}${text("after")}</w:body></w:document>`;
  const zip = buildStoredZip([{ name: "word/document.xml", data: new TextEncoder().encode(xml) }]);
  const [page] = layoutDocxDocument(await parseDocxArchive(zip, "a.docx")).pages;
  const [grown, other] = page?.shapes ?? [];
  return {
    bottom: (grown?.y ?? 0) + (grown?.height ?? 0),
    other: [other?.width, other?.height].map((v) => Math.round(v ?? 0)),
    after: page?.lines.find((line) => line.runs[0]?.text === "after")?.y ?? 0,
  };
}

describe("#2594 auto-fit boxes inside a group", () => {
  it("make the group take the room, without resizing the other members", async () => {
    for (const content of [paragraphs, `${table}${text("under")}`]) {
      const { bottom, other, after } = await lay(content);
      expect(bottom).toBeGreaterThan(54 + 80);
      expect(after).toBeGreaterThanOrEqual(bottom);
      expect(other).toEqual([50, 30]);
    }
  });
});

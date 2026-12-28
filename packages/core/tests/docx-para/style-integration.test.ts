import { expect, test } from "vitest";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

async function parseStyled(body: string, styles: string) {
  const encode = new TextEncoder();
  return parseDocxArchive(
    buildStoredZip([
      {
        name: "word/document.xml",
        data: encode.encode(`<w:document><w:body>${body}</w:body></w:document>`),
      },
      { name: "word/styles.xml", data: encode.encode(`<w:styles>${styles}</w:styles>`) },
    ]),
    "style-integration.docx",
  );
}

test("#2761 merges style tabs with direct clear and insertion", async () => {
  const styles =
    '<w:style w:type="paragraph" w:styleId="TabStyle"><w:pPr><w:tabs><w:tab w:val="left" w:pos="1440"/><w:tab w:val="right" w:pos="2880"/></w:tabs></w:pPr></w:style>';
  const body =
    '<w:p><w:pPr><w:pStyle w:val="TabStyle"/><w:tabs><w:tab w:val="clear" w:pos="1440"/><w:tab w:val="center" w:pos="1800"/></w:tabs></w:pPr><w:r><w:t>A</w:t><w:tab/><w:t>B</w:t></w:r></w:p>';
  const first = (await parseStyled(body, styles)).blocks[0];
  expect(first?.kind === "paragraph" ? first.tabs : []).toEqual([
    { posPt: 90, align: "center" },
    { posPt: 144, align: "right" },
  ]);
});

test("#2760 hides runs by character style unless directly cleared", async () => {
  const styles =
    '<w:style w:type="character" w:styleId="Quiet"><w:rPr><w:vanish/></w:rPr></w:style>';
  const body =
    '<w:p><w:r><w:rPr><w:rStyle w:val="Quiet"/></w:rPr><w:t>Hidden style</w:t></w:r><w:r><w:rPr><w:rStyle w:val="Quiet"/><w:vanish w:val="0"/></w:rPr><w:t>Visible override</w:t></w:r></w:p>';
  const first = (await parseStyled(body, styles)).blocks[0];
  expect(first?.kind === "paragraph" ? first.runs.map((run) => run.text) : []).toEqual([
    "Visible override",
  ]);
});

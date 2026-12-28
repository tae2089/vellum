import { expect, test } from "@playwright/test";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const part = (name: string, xml: string) => ({ name, data: new TextEncoder().encode(xml) });
const numbering = part(
  "word/numbering.xml",
  `<w:numbering ${NS}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:lvlText w:val="888888."/><w:pPr><w:ind w:left="1440" w:hanging="1440"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`,
);
const settings = part(
  "word/settings.xml",
  `<w:settings ${NS}><w:displayBackgroundShape/></w:settings>`,
);

test("DOCX text and list numbers are white on a black page #3442", async ({ page: p }) => {
  const listed =
    '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>MMMM</w:t></w:r></w:p>';
  const canvas = await openDocx(p, `<w:background w:color="000000"/>${listed}`, "", [
    numbering,
    settings,
  ]);
  // The number starts at the 54pt margin and the text 72pt after it.
  for (const x of [54, 126]) {
    const found = await countColors(canvas, { x, y: 54, width: 40, height: 16 });
    expect(found.white).toBeGreaterThan(20);
  }
});

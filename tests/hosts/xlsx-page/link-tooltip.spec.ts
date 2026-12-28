import { expect, type Page, test } from "@playwright/test";
import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer";
import {
  anchored,
  linkedBook,
  linkedDoc,
} from "../../../packages/core/tests/xlsx-page/link-fixtures";
import { fixtureWorkbookBytes } from "../../../packages/core/tests/xlsx-workbook-fixture";
import { captureSheet } from "../xlsx-style-fixture";

const tooltip = "작성자 설명 & Review";
const xmlTip = 'tooltip="작성자 설명 &amp; Review"';

function linkedSlide() {
  const files = {
    "ppt/presentation.xml":
      '<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst></p:presentation>',
    "ppt/_rels/presentation.xml.rels":
      '<Relationships><Relationship Id="r1" Target="slides/slide1.xml"/></Relationships>',
    "ppt/slides/slide1.xml": `<p:sld><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="508000" y="508000"/><a:ext cx="3800000" cy="700000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr><a:hlinkClick r:id="link" ${xmlTip}/></a:rPr><a:t>Slide link</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
    "ppt/slides/_rels/slide1.xml.rels": `<Relationships><Relationship Id="link" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" TargetMode="External" Target="${anchored.replace("&", "&amp;")}"/></Relationships>`,
  };
  return buildStoredZip(
    Object.entries(files).map(([name, body]) => ({ name, data: new TextEncoder().encode(body) })),
  );
}

async function open(p: Page, name: string, bytes: Uint8Array) {
  await p.goto("/");
  await p
    .locator("#file-picker")
    .setInputFiles({ name, mimeType: "application/octet-stream", buffer: Buffer.from(bytes) });
}

test("Office author screen tips are exposed by WC links and unnamed links still work #2952", async ({
  page: p,
}, info) => {
  for (const [name, bytes] of [
    ["tip.xlsx", linkedBook(xmlTip)],
    ["tip.docx", linkedDoc(`w:${xmlTip}`)],
    ["tip.pptx", linkedSlide()],
  ] as const) {
    await open(p, name, bytes);
    const link = p.getByRole("link", { name: tooltip });
    await expect(link).toHaveAttribute("title", tooltip);
    await expect(link).toHaveAttribute("href", anchored);
  }
  await open(p, "plain.xlsx", linkedBook());
  await expect(p.getByRole("link", { name: anchored })).toHaveAttribute("title", anchored);
  const internal = fixtureWorkbookBytes([
    {
      name: "Source",
      rows: [["Internal link"]],
      tail: `<hyperlinks><hyperlink ref="A1" location="Target!A1" ${xmlTip}/></hyperlinks>`,
    },
    { name: "Target", rows: [["Destination"]] },
  ]);
  await open(p, "internal.xlsx", internal);
  const button = p.getByRole("button", { name: tooltip });
  await expect(button).toHaveAttribute("title", tooltip);
  await captureSheet(p, info, 2952);
  await button.click();
  await expect(p.getByRole("button", { name: "Page 2", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
});

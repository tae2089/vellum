import { expect, test } from "@playwright/test";
import { anchor, openFloats } from "./float-fixture";

test("#3548 DOCX link of a picture in a shape group", async ({ page: p }) => {
  const xfrm = '<a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="762000"/></a:xfrm>';
  const pic = `<pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="p"><a:hlinkClick r:id="link"/></pic:cNvPr></pic:nvPicPr><pic:blipFill><a:blip r:embed="img"/></pic:blipFill><pic:spPr>${xfrm}</pic:spPr></pic:pic>`;
  const group = `<wpg:wgp><wpg:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="762000"/><a:chOff x="0" y="0"/><a:chExt cx="1270000" cy="762000"/></a:xfrm></wpg:grpSpPr>${pic}</wpg:wgp>`;
  const rels =
    '<Relationships><Relationship Id="img" Type="image" Target="media/dot.png"/><Relationship Id="link" Type="hyperlink" TargetMode="External" Target="https://example.com/"/></Relationships>';
  await openFloats(p, `<w:p>${anchor(group, {})}<w:r><w:t>body</w:t></w:r></w:p>`, {
    "word/_rels/document.xml.rels": rels,
  });
  await expect(p.locator('.page-slot[data-page="0"] .link-layer a')).toHaveAttribute(
    "href",
    "https://example.com/",
  );
});

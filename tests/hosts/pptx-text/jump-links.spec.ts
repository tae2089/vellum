import { expect, test } from "@playwright/test";
import { button } from "../edit-fixture";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { para, textBox } from "./fixture";

test("PPTX next slide link moves to the next slide #2826", async ({ page: p }, info) => {
  const link = para(
    '<a:r><a:rPr sz="3000"><a:hlinkClick r:id="" action="ppaction://hlinkshowjump?jump=nextslide"/></a:rPr><a:t>Next</a:t></a:r>',
  );
  const slide = (content: string) =>
    `<p:sld><p:cSld><p:spTree>${content}</p:spTree></p:cSld></p:sld>`;
  await openSlide(p, textBox(40, 40, 200, 60, link), {
    "ppt/presentation.xml":
      '<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="r1"/><p:sldId id="257" r:id="r2"/></p:sldIdLst></p:presentation>',
    "ppt/_rels/presentation.xml.rels":
      '<Relationships><Relationship Id="r1" Target="slides/slide1.xml"/><Relationship Id="r2" Target="slides/slide2.xml"/></Relationships>',
    "ppt/slides/slide2.xml": slide(""),
  });
  const anchor = p.locator(".link-layer a, .link-layer button").first();
  await expect(anchor).toBeAttached();
  await captureSlide(p, info, 2826);
  await anchor.click();
  await expect(button(p, "Page 2")).toHaveAttribute("aria-current", /.+/);
});

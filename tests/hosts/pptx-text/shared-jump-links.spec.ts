import { expect, test } from "@playwright/test";
import { button } from "../edit-fixture";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { para, run, textBox } from "./fixture";

test("PPTX master shape next link follows the slide on screen #2826", async ({ page: p }, info) => {
  const link = '<a:hlinkClick r:id="" action="ppaction://hlinkshowjump?jump=nextslide"/>';
  const shape = textBox(40, 40, 200, 60, para(run("Next", 'sz="3000"'))).replace(
    "<p:nvSpPr>",
    `<p:nvSpPr><p:cNvPr id="2" name="n">${link}</p:cNvPr>`,
  );
  const part = (tag: string, content: string) =>
    `<p:${tag}><p:cSld><p:spTree>${content}</p:spTree></p:cSld></p:${tag}>`;
  const rel = (id: string, type: string, target: string) =>
    `<Relationship Id="${id}" Type="x/${type}" Target="${target}"/>`;
  const slideRel = `<Relationships>${rel("r1", "slideLayout", "../slideLayouts/slideLayout1.xml")}</Relationships>`;
  const slides = [1, 2, 3];
  await openSlide(p, "", {
    "ppt/presentation.xml": `<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst>${slides.map((n) => `<p:sldId id="${255 + n}" r:id="r${n}"/>`).join("")}</p:sldIdLst></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": `<Relationships>${slides.map((n) => rel(`r${n}`, "slide", `slides/slide${n}.xml`)).join("")}</Relationships>`,
    ...Object.fromEntries(slides.map((n) => [`ppt/slides/slide${n}.xml`, part("sld", "")])),
    ...Object.fromEntries(slides.map((n) => [`ppt/slides/_rels/slide${n}.xml.rels`, slideRel])),
    "ppt/slideLayouts/slideLayout1.xml": part("sldLayout", ""),
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels": `<Relationships>${rel("r1", "slideMaster", "../slideMasters/slideMaster1.xml")}</Relationships>`,
    "ppt/slideMasters/slideMaster1.xml": part("sldMaster", shape),
  });
  const first = p.locator(".link-layer a, .link-layer button").first();
  await expect(first).toBeAttached();
  await captureSlide(p, info, 2826);
  await first.click();
  await expect(button(p, "Page 2")).toHaveAttribute("aria-current", /.+/);
});

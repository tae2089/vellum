import { expect, it } from "vitest";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { parsePptxArchive } from "../../src/adapters/pptx/pptx-parser.js";

it("#2481 isolates slide and layout color-map variants without mutating the master", async () => {
  const rel = (id: string, target: string) => `<Relationship Id="${id}" Target="${target}"/>`;
  const rels = (...items: string[]) => `<Relationships>${items.join("")}</Relationships>`;
  const base =
    '<p:cSld><p:spTree><p:sp><p:spPr><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></p:spPr></p:sp></p:spTree></p:cSld>';
  const sld = (mapping: string) => `<p:sld>${base}${mapping}</p:sld>`;
  const part: Record<string, string> = {
    "ppt/presentation.xml":
      '<p:presentation><p:sldIdLst><p:sldId r:id="s1"/><p:sldId r:id="s2"/><p:sldId r:id="s3"/></p:sldIdLst></p:presentation>',
    "ppt/_rels/presentation.xml.rels": rels(
      ...[1, 2, 3].map((i) => rel(`s${i}`, `slides/slide${i}.xml`)),
    ),
    "ppt/slideMasters/slideMaster1.xml":
      '<p:sldMaster><p:cSld><p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill></p:bgPr></p:bg></p:cSld><p:clrMap bg1="lt1" accent1="accent4"/></p:sldMaster>',
    "ppt/slideLayouts/slideLayout1.xml":
      '<p:sldLayout><p:clrMapOvr><a:overrideClrMapping accent1="accent3"/></p:clrMapOvr></p:sldLayout>',
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels": rels(
      rel("m", "../slideMasters/slideMaster1.xml"),
    ),
    "ppt/slides/slide1.xml": sld(
      '<p:clrMapOvr><a:overrideClrMapping bg1="dk1" accent1="accent2"/></p:clrMapOvr>',
    ),
    "ppt/slides/slide2.xml": sld(""),
    "ppt/slides/slide3.xml": sld("<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>"),
  };
  for (const n of [1, 2, 3])
    part[`ppt/slides/_rels/slide${n}.xml.rels`] = rels(
      rel("l", "../slideLayouts/slideLayout1.xml"),
    );
  const bytes = buildStoredZip(
    Object.entries(part).map(([name, xml]) => ({ name, data: new TextEncoder().encode(xml) })),
  );
  const document = await parsePptxArchive(bytes, "color-map.pptx");
  expect(
    document.slides.map((slide) => [slide.backgroundColor, slide.textBoxes[0]?.fillColor]),
  ).toEqual([
    ["#0f172a", "#f97316"],
    ["#ffffff", "#10b981"],
    ["#ffffff", "#8b5cf6"],
  ]);
});

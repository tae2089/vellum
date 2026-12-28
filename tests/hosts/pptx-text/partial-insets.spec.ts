import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";

test("PPTX layout inset keeps the master's other sides #3456", async ({ page: p }, info) => {
  const ph = '<p:ph type="body" idx="1"/>';
  const holder = (bodyPr: string) =>
    textBox(40, 40, 400, 200, "", "", ph).replace("<a:bodyPr/>", bodyPr);
  const tree = (content: string) => `<p:cSld><p:spTree>${content}</p:spTree></p:cSld>`;
  const rel = (kind: string, target: string) =>
    `<Relationships><Relationship Id="r1" Type="x/${kind}" Target="${target}"/></Relationships>`;
  const canvas = await openSlide(p, textBox(40, 40, 400, 200, para(run("HHHH")), "", ph), {
    "ppt/slideMasters/slideMaster1.xml": `<p:sldMaster>${tree(holder('<a:bodyPr tIns="1016000"/>'))}</p:sldMaster>`,
    "ppt/slideLayouts/slideLayout1.xml": `<p:sldLayout>${tree(holder('<a:bodyPr lIns="508000"/>'))}</p:sldLayout>`,
    "ppt/slides/_rels/slide1.xml.rels": rel("slideLayout", "../slideLayouts/slideLayout1.xml"),
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels": rel(
      "slideMaster",
      "../slideMasters/slideMaster1.xml",
    ),
  });
  await captureSlide(p, info, 3456);
  const text = await ink(canvas, [40, 40, 400, 200]);
  expect(text.top - 40).toBeGreaterThan(75);
  expect(text.left - 40).toBeGreaterThan(36);
});

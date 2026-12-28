import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, textBox } from "./fixture";

test("PPTX master placeholder styles reach the slide #2781", async ({ page: p }, info) => {
  const ph = '<p:ph type="body" idx="1"/>';
  const lst =
    '<a:lvl1pPr algn="ctr"><a:buChar char="•"/><a:defRPr sz="2800"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:defRPr></a:lvl1pPr>';
  const master = textBox(40, 40, 400, 200, "", lst, ph).replace(
    "<a:bodyPr/>",
    '<a:bodyPr anchor="b"/>',
  );
  const tree = (content: string) => `<p:cSld><p:spTree>${content}</p:spTree></p:cSld>`;
  const rel = (kind: string, target: string) =>
    `<Relationships><Relationship Id="r1" Type="x/${kind}" Target="${target}"/></Relationships>`;
  const canvas = await openSlide(
    p,
    textBox(40, 40, 400, 200, para("<a:r><a:t>Body</a:t></a:r>"), "", ph),
    {
      "ppt/slideMasters/slideMaster1.xml": `<p:sldMaster>${tree(master)}</p:sldMaster>`,
      "ppt/slideLayouts/slideLayout1.xml": `<p:sldLayout>${tree(textBox(40, 40, 400, 200, "", "", ph))}</p:sldLayout>`,
      "ppt/slides/_rels/slide1.xml.rels": rel("slideLayout", "../slideLayouts/slideLayout1.xml"),
      "ppt/slideLayouts/_rels/slideLayout1.xml.rels": rel(
        "slideMaster",
        "../slideMasters/slideMaster1.xml",
      ),
    },
  );
  await captureSlide(p, info, 2781);
  const text = await ink(canvas, [40, 40, 400, 200]);
  // Bottom anchored and centered.
  expect(text.top).toBeGreaterThan(180);
  expect((text.left + text.right) / 2).toBeGreaterThan(200);
  expect((text.left + text.right) / 2).toBeLessThan(280);
});

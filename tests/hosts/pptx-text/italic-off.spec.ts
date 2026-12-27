import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, textBox } from "./fixture";

test("PPTX shape list style turns inherited italic off #2780", async ({ page: p }, info) => {
  const text = para("<a:r><a:t>Upright HHHHllll</a:t></a:r>");
  const level = (flags: string) => `<a:lvl1pPr><a:defRPr sz="3200" ${flags}/></a:lvl1pPr>`;
  const master = `<p:sldMaster><p:txStyles><p:bodyStyle>${level('i="1"')}</p:bodyStyle></p:txStyles></p:sldMaster>`;
  const layout = `<p:sldLayout><p:cSld><p:spTree>${textBox(40, 200, 400, 60, "", level('i="0"'), '<p:ph idx="2"/>')}</p:spTree></p:cSld></p:sldLayout>`;
  const rel = (target: string) =>
    `<Relationships><Relationship Id="r1" Type="x/${target.includes("Layout") ? "slideLayout" : "slideMaster"}" Target="${target}"/></Relationships>`;
  const canvas = await openSlide(
    p,
    [
      textBox(40, 20, 400, 60, text, "", '<p:ph idx="1"/>'),
      textBox(40, 110, 400, 60, text, level('i="0"'), '<p:ph idx="1"/>'),
      textBox(40, 200, 400, 60, text, "", '<p:ph idx="2"/>'),
    ].join(""),
    {
      "ppt/slideMasters/slideMaster1.xml": master,
      "ppt/slideLayouts/slideLayout1.xml": layout,
      "ppt/slides/_rels/slide1.xml.rels": rel("../slideLayouts/slideLayout1.xml"),
      "ppt/slideLayouts/_rels/slideLayout1.xml.rels": rel("../slideMasters/slideMaster1.xml"),
    },
  );
  await captureSlide(p, info, 2780);
  // A sheared stem covers more columns than an upright one, so compare the left "H".
  const stem = (y: number) => ink(canvas, [40, y, 14, 30]);
  const [italic, byShape, byLayout] = [await stem(20), await stem(110), await stem(200)];
  expect(italic.count).toBeGreaterThan(0);
  const slant = async (y: number) => {
    const top = await ink(canvas, [40, y + 10, 20, 6]);
    const bottom = await ink(canvas, [40, y + 24, 20, 6]);
    return top.left - bottom.left;
  };
  expect(await slant(20)).toBeGreaterThan(1.5);
  // Antialiasing may move an upright edge by one device pixel (WebKit).
  expect(Math.abs(await slant(110))).toBeLessThanOrEqual(1);
  expect(Math.abs(await slant(200))).toBeLessThanOrEqual(1);
  expect(byShape.count).toBeGreaterThan(0);
  expect(byLayout.count).toBeGreaterThan(0);
});

import { expect, test } from "@playwright/test";
import { anchor, openFloats, spans } from "./float-fixture";

test("#3544 DOCX stacked letters of a text box are searchable", async ({ page: p }) => {
  const box =
    '<wps:wsp><wps:spPr><a:prstGeom prst="rect"/></wps:spPr><wps:txbx><w:txbxContent><w:p><w:r><w:t>쌓은글</w:t></w:r></w:p></w:txbxContent></wps:txbx><wps:bodyPr vert="wordArtVert"/></wps:wsp>';
  await openFloats(
    p,
    `<w:p>${anchor(box, { width: 60, height: 120 })}<w:r><w:t>body</w:t></w:r></w:p>`,
  );
  const letters = async () => (await spans(p)).filter((s) => "쌓은글".includes(s.text));
  await expect.poll(async () => (await letters()).length).toBe(3);
  const tops = (await letters()).map((s) => Math.round(s.y));
  expect(new Set(tops).size).toBe(3);
});

test("#3715 DOCX table in a box of stacked letters is not lost", async ({ page: p }) => {
  const table =
    '<w:tbl><w:tblGrid><w:gridCol w:w="1500"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>표글</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
  const box = `<wps:wsp><wps:spPr><a:prstGeom prst="rect"/></wps:spPr><wps:txbx><w:txbxContent>${table}<w:p/></w:txbxContent></wps:txbx><wps:bodyPr vert="wordArtVert"/></wps:wsp>`;
  await openFloats(
    p,
    `<w:p>${anchor(box, { width: 60, height: 120 })}<w:r><w:t>body</w:t></w:r></w:p>`,
  );
  await expect
    .poll(async () => (await spans(p)).filter((s) => "표글".includes(s.text)).length)
    .toBe(2);
});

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

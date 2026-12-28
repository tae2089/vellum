import { expect, test } from "@playwright/test";
import { anchor, openFloats, spans } from "./float-fixture";

test("#3543 DOCX vertical text box turns its table too", async ({ page: p }) => {
  const table =
    '<w:tbl><w:tblGrid><w:gridCol w:w="1500"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>가나다</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
  const box = `<wps:wsp><wps:spPr><a:prstGeom prst="rect"/></wps:spPr><wps:txbx><w:txbxContent>${table}<w:p/></w:txbxContent></wps:txbx><wps:bodyPr vert="eaVert"/></wps:wsp>`;
  await openFloats(
    p,
    `<w:p>${anchor(box, { width: 100, height: 160 })}<w:r><w:t>body</w:t></w:r></w:p>`,
  );
  const letters = async () => (await spans(p)).filter((s) => "가나다".includes(s.text));
  // Vertical text has one box for each letter, one under the other.
  await expect.poll(async () => (await letters()).length).toBe(3);
  expect(new Set((await letters()).map((s) => Math.round(s.y))).size).toBe(3);
});

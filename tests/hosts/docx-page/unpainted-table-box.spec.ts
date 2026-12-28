import { expect, test } from "@playwright/test";
import { anchor, openFloats, spans } from "./float-fixture";

test("#3546 DOCX unpainted floating box keeps its table at the box", async ({ page: p }) => {
  const table =
    '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>inside</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
  const box = `<wps:wsp><wps:spPr><a:prstGeom prst="rect"/></wps:spPr><wps:txbx><w:txbxContent>${table}<w:p/></w:txbxContent></wps:txbx></wps:wsp>`;
  const placed = anchor(box, {
    width: 120,
    height: 60,
    horizontal:
      '<wp:positionH relativeFrom="column"><wp:posOffset>2540000</wp:posOffset></wp:positionH>',
  });
  await openFloats(p, `<w:p>${placed}<w:r><w:t>body</w:t></w:r></w:p>`);
  await expect.poll(async () => (await spans(p)).some((s) => s.text === "inside")).toBe(true);
  expect((await spans(p)).find((s) => s.text === "inside")?.x).toBeGreaterThan(240);
});

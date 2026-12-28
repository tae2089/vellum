import { expect, test } from "@playwright/test";
import { anchor, openFloats, spans } from "./float-fixture";

test("#3708 DOCX text box with a picture keeps its text", async ({ page: p }) => {
  const picture =
    '<w:r><w:drawing><wp:inline><wp:extent cx="381000" cy="381000"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="img"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
  const box = `<wps:wsp><wps:spPr><a:prstGeom prst="rect"/></wps:spPr><wps:txbx><w:txbxContent><w:p><w:r><w:t>caption</w:t></w:r></w:p><w:p>${picture}</w:p></w:txbxContent></wps:txbx></wps:wsp>`;
  await openFloats(
    p,
    `<w:p>${anchor(box, { width: 150, height: 90 })}<w:r><w:t>body</w:t></w:r></w:p>`,
  );
  await expect.poll(async () => (await spans(p)).some((s) => s.text === "caption")).toBe(true);
});

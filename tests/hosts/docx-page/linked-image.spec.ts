import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { emu, openFloats, spans } from "./float-fixture";

const picture = (blip: string) =>
  `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="${emu(200)}" cy="${emu(100)}"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip ${blip}/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;

test("#2830 DOCX linked and broken pictures keep their place", async ({ page: p }, info) => {
  const after = "<w:p><w:r><w:t>After</w:t></w:r></w:p>";
  await openFloats(p, `${picture('r:link="img"')}${picture('r:embed="gone"')}${after}`);
  const below = (await spans(p)).find((s) => s.text === "After");
  expect(below?.y).toBeGreaterThanOrEqual(54 + 200);
  await expect(p.getByText("Document warnings (2)")).toBeVisible();
  await captureTable(p, info, 2830);
});

import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { emu, openFloats, spans } from "./float-fixture";

test("#2832 DOCX hidden pictures are not shown", async ({ page: p }, info) => {
  const picture = `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="${emu(200)}" cy="${emu(100)}"/><wp:docPr id="9" name="p9" hidden="1"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="img"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  const text = (value: string) => `<w:p><w:r><w:t>${value}</w:t></w:r></w:p>`;
  await openFloats(p, `${text("Before")}${picture}${text("After")}`);
  const after = (await spans(p)).find((s) => s.text === "After");
  expect(after?.y).toBeLessThan(54 + 90);
  await captureTable(p, info, 2832);
});

import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { openFloats, spans } from "./float-fixture";

test("#2612 DOCX endnotes stay on the last page of the body", async ({ page: p }, info) => {
  const note =
    '<w:endnotes><w:endnote w:id="1"><w:p><w:r><w:t>closing note</w:t></w:r></w:p></w:endnote></w:endnotes>';
  await openFloats(p, '<w:p><w:r><w:t>body</w:t><w:endnoteReference w:id="1"/></w:r></w:p>', {
    "word/endnotes.xml": note,
  });
  const found = await spans(p);
  const end = found.find((s) => s.text.includes("closing note"));
  expect(end?.y).toBeLessThan(120);
  await expect(p.locator(".page-slot")).toHaveCount(1);
  await captureTable(p, info, 2612);
});

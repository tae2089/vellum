import { test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { expectHeader, field, openWithHeader } from "./header-fixture";

test("#2823 DOCX NUMPAGES stays decimal in a roman-numbered section", async ({ page: p }, info) => {
  const text = (value: string, props = "") =>
    `<w:p><w:pPr>${props}</w:pPr><w:r><w:t>${value}</w:t></w:r></w:p>`;
  const body = `${text("one")}${text("two", "<w:pageBreakBefore/>")}${text("three", "<w:pageBreakBefore/>")}<w:sectPr><w:headerReference w:type="default" r:id="rh"/><w:pgNumType w:fmt="lowerRoman"/></w:sectPr>`;
  const header = `${field("PAGE")}<w:r><w:t>/</w:t></w:r>${field("NUMPAGES")}`;
  await openWithHeader(p, body, header);
  await expectHeader(p, 2, "HDR:iii/3");
  await captureTable(p, info, 2823);
});

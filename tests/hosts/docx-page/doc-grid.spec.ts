import { expect, test } from "@playwright/test";
import { captureTable, openTable, paragraph } from "../docx-table-fixture";
import { spans } from "./float-fixture";

test("#2478 DOCX lines follow the document grid", async ({ page: p }, info) => {
  await openTable(
    p,
    `${paragraph("first")}${paragraph("second")}<w:sectPr><w:docGrid w:type="lines" w:linePitch="800"/></w:sectPr>`,
  );
  const [first, second] = await spans(p);
  expect((second?.y ?? 0) - (first?.y ?? 0)).toBeGreaterThan(38);
  await captureTable(p, info, 2478);
});

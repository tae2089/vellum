import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { emu, openFloats, spans } from "./float-fixture";

const text = (value: string) => `<w:p><w:r><w:t>${value}</w:t></w:r></w:p>`;

test("#2594 DOCX auto-fit box with a table does not cover what follows", async ({
  page: p,
}, info) => {
  const rows = Array.from({ length: 8 }, (_, i) => `<w:tr><w:tc>${text(`row${i}`)}</w:tc></w:tr>`);
  const table = `<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>${rows.join("")}</w:tbl>`;
  const box = `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="${emu(150)}" cy="${emu(30)}"/><a:graphic><a:graphicData><wps:wsp><wps:spPr><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="FFFF00"/></a:solidFill></wps:spPr><wps:txbx><w:txbxContent>${table}${text("under")}</w:txbxContent></wps:txbx><wps:bodyPr><a:spAutoFit/></wps:bodyPr></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  await openFloats(p, `${box}${text("after")}`);
  const found = await spans(p);
  const y = (value: string) => found.find((s) => s.text === value)?.y ?? 0;
  expect(y("after")).toBeGreaterThan(y("under") + 10);
  await captureTable(p, info, 2594);
});

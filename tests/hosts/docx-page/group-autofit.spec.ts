import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { emu, openFloats, spans } from "./float-fixture";

const text = (value: string) => `<w:p><w:r><w:t>${value}</w:t></w:r></w:p>`;

test("#2594 DOCX auto-fit box in a group does not cover what follows", async ({
  page: p,
}, info) => {
  const xfrm = (extra = "") =>
    `<a:xfrm><a:off x="0" y="0"/><a:ext cx="${emu(150)}" cy="${emu(30)}"/>${extra}</a:xfrm>`;
  const content = Array.from({ length: 6 }, (_, i) => text(`inside${i}`)).join("");
  const member = `<wps:wsp><wps:spPr>${xfrm()}<a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="FFFF00"/></a:solidFill></wps:spPr><wps:txbx><w:txbxContent>${content}</w:txbxContent></wps:txbx><wps:bodyPr><a:spAutoFit/></wps:bodyPr></wps:wsp>`;
  const child = `<a:chOff x="0" y="0"/><a:chExt cx="${emu(150)}" cy="${emu(30)}"/>`;
  await openFloats(
    p,
    `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="${emu(150)}" cy="${emu(30)}"/><a:graphic><a:graphicData><wpg:wgp><wpg:grpSpPr>${xfrm(child)}</wpg:grpSpPr>${member}</wpg:wgp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>${text("after")}`,
  );
  const found = await spans(p);
  const y = (value: string) => found.find((s) => s.text === value)?.y ?? 0;
  expect(y("after")).toBeGreaterThan(y("inside5") + 10);
  await captureTable(p, info, 2594);
});

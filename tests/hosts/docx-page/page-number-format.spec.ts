import { test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { expectHeader, field, openWithHeader } from "./header-fixture";

const formats = [
  ["numberInDash", "- 1 -"],
  ["decimalEnclosedCircle", "②"],
  ["ganada", "다"],
  ["chosung", "ㄹ"],
  ["koreanDigital", "오"],
  ["ideographDigital", "六"],
  ["decimalFullWidth", "７"],
] as const;

test("#2824 DOCX headers use the section page number format", async ({ page: p }, info) => {
  const setup = (fmt: string) =>
    `<w:sectPr><w:headerReference w:type="default" r:id="rh"/><w:type w:val="nextPage"/><w:pgNumType w:fmt="${fmt}"/></w:sectPr>`;
  const last = formats.length - 1;
  const body = formats
    .map(([fmt], i) => {
      const props = i < last ? `<w:pPr>${setup(fmt)}</w:pPr>` : "";
      return `<w:p>${props}<w:r><w:t>${fmt}</w:t></w:r></w:p>${i < last ? "" : setup(fmt)}`;
    })
    .join("");
  await openWithHeader(p, body, field("PAGE"));
  for (const [i, [, label]] of formats.entries()) await expectHeader(p, i, `HDR:${label}`);
  await captureTable(p, info, 2824);
});

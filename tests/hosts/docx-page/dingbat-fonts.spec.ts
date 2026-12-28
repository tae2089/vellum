import { expect, test } from "@playwright/test";
import { openFloats } from "./float-fixture";

test("#3468 DOCX Webdings and Wingdings 2 and 3 symbols", async ({ page: p }) => {
  const sym = (font: string, code: string) =>
    `<w:r><w:sym w:font="${font}" w:char="${code}"/></w:r>`;
  await openFloats(
    p,
    `<w:p>${sym("Webdings", "F034")}${sym("Wingdings 2", "F052")}${sym("Wingdings 3", "F0D2")}</w:p>`,
  );
  await expect(p.locator('.page-slot[data-page="0"] .text-layer')).toHaveText(/▶\s*☑\s*→/);
});

test("#3550 DOCX further Webdings and Wingdings symbols", async ({ page: p }) => {
  const sym = (font: string, code: string) =>
    `<w:r><w:sym w:font="${font}" w:char="${code}"/></w:r>`;
  await openFloats(p, `<w:p>${sym("Webdings", "F021")}${sym("Wingdings", "F043")}</w:p>`);
  await expect(p.locator('.page-slot[data-page="0"] .text-layer')).toHaveText(/🕷\s*👍/);
});
